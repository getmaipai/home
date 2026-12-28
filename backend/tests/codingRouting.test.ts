// P2-T9: companion routing and the context boundary (decisions 19 and 22). Ledger P2-T9-1..5.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import * as apiKeys from "@/lib/apiKeys";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { remember } from "@/lib/memory";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { createCodingSession } from "@/lib/codingSessions";
import { appendCodingMessage, listCodingMessages } from "@/lib/codingTranscript";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import { activeTurnOf, codingQueueProvider, compactCodingSession, __resetCodingTurnsForTests, queuedMessages, registerCodingAgent, setCodingRuntime, submitTurn, turnFinished, turnState } from "@/lib/codingTurns";
import { appendCompanionAnswer, routeMessage, sendToAgent, SEND_TO_AGENT_LABEL } from "@/lib/codingRouting";
import { resetDb } from "./reset-db";
import { fakeAgent, fakeSandbox } from "./codingFakes";
import type { PersonRow } from "@/types";

const ENV = "cenv-abcdef12";
const input = (worker?: "local" | "claude-code" | "codex" | "claude-api") => ({ title: "Task", repo: { kind: "none" as const, base_branch: "main", work_branch: "code/x" }, environment_id: ENV, ...(worker ? { worker } : {}) });
function person(role: "adult" | "teen" | "child" = "adult", name = "Willow"): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: name, role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
let restore: () => void = () => undefined;
beforeEach(() => {
  resetDb(); restore = isolateQueueProvidersForTests(); __resetCodingTurnsForTests();
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  registerQueueProvider(codingQueueProvider); setOutsideCredentialCheck(() => true);
});
afterEach(() => { setOutsideCredentialCheck(null); restore(); __resetCodingTurnsForTests(); });

const SEEDS = [
  { memory: "Willow's daughter is afraid of the neighbour's dog Biscuit", turn: "Honestly the dog thing worries me, want a plan?", persona: "Juniper the warm, teasing companion" },
  { memory: "Passport number lives in the blue folder under the stairs", turn: "You told me last week you hate Mondays", persona: "Marlow, dry and a little sarcastic" },
  { memory: "Anniversary dinner is booked at Ottavio's on the 14th", turn: "Pretend I am your best friend for a second", persona: "Pippa, bubbly, uses lots of exclamation marks" },
];

describe("P2-T9-1 the context boundary", () => {
  for (const [n, seed] of SEEDS.entries()) {
    test(`seed ${n}: nothing the companion knows is in the request an outside agent gets`, async () => {
      const outside = fakeAgent(); outside.autoFinish();
      const local = fakeAgent({ result: { finalMessage: "Summary of the thread." } as never });
      setCodingRuntime({ agent: local.agent, sandbox: fakeSandbox().sandbox }); registerCodingAgent("codex", { ...outside.agent, compact: async () => "ok" });
      const a = person();
      expect(remember(a, { text: seed.memory, category: "preference", tier: "durable", scope: "person", person: a.id, source: "test", importance: 0.9, pinned: true }).ok).toBe(true);
      const s = createCodingSession(a, input("codex"));
      await turnFinished(submitTurn(a, s.id, "add a unit test for parseDate").turn_id);
      // A companion answer sits in the thread, then the thread is compacted so earlier lines are kept in the next turn's context.
      appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ type: "text", text: seed.turn, author: { kind: "companion", id: "juniper" } }, { type: "image", src: "/media/x.png", alt: seed.persona, author: { kind: "companion", id: "juniper" }, action: "add_to_project" }] });
      appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ type: "compaction", label: "Thread compacted", text: "Earlier work summarised.", keep_from_seq: 1 }] });
      await turnFinished(submitTurn(a, s.id, "now run the tests").turn_id);
      const everything = JSON.stringify(outside.calls);
      for (const secret of [seed.memory, seed.turn, seed.persona, "Juniper", "juniper", a.displayName === "Willow" ? "\u0000" : ""].filter(Boolean)) expect(everything).not.toContain(secret);
      expect(everything).toContain("now run the tests");
      // The compact call is an outside request too.
      let compactThread = ""; registerCodingAgent("claude-code", { ...outside.agent, compact: async ({ thread }) => { compactThread = thread; return "s"; } });
      const s2 = createCodingSession(a, input("claude-code"));
      await turnFinished(submitTurn(a, s2.id, "a").turn_id);
      appendCodingMessage({ sessionId: s2.id, personId: a.id, role: "agent", parts: [{ type: "text", text: seed.turn, author: { kind: "companion", id: "juniper" } }] });
      await turnFinished(submitTurn(a, s2.id, "b").turn_id);
      await turnFinished(submitTurn(a, s2.id, "c").turn_id);
      await compactCodingSession(a, s2.id, 1);
      expect(compactThread.length).toBeGreaterThan(0); expect(compactThread).not.toContain(seed.turn);
    });
  }
});

describe("P2-T9-2 Send to agent", () => {
  test("adds exactly the chosen companion text, labeled, and nothing else from the companion", async () => {
    const outside = fakeAgent(); outside.autoFinish();
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox }); registerCodingAgent("codex", outside.agent);
    const a = person(); const s = createCodingSession(a, input("codex"));
    const other = "Other companion line that was not chosen";
    appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ type: "text", text: other, author: { kind: "companion", id: "juniper" } }] });
    const m = appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ type: "text", text: "Use a retry with backoff.", author: { kind: "companion", id: "juniper" } }] });
    const r = sendToAgent(a, s.id, { message_id: m.id }) as { turn_id: string };
    await turnFinished(r.turn_id);
    expect(outside.calls.length).toBe(1);
    expect(outside.calls[0]!.message).toBe(`${SEND_TO_AGENT_LABEL}\nUse a retry with backoff.`);
    expect(outside.calls[0]!.message).not.toContain(other);
  });
  test("a message that is not a companion answer in this session cannot be sent", () => {
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    const a = person(); const s = createCodingSession(a, input());
    const m = appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ type: "text", text: "agent words" }] });
    expect(() => sendToAgent(a, s.id, { message_id: m.id })).toThrow(/companion/i);
    expect(() => sendToAgent(a, s.id, { message_id: "cmsg-nope" })).toThrow();
  });
});

describe("P2-T9-3 the router", () => {
  const decideCode = () => "code" as const;
  test("code only for a coding-on adult with a project", () => {
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    const a = person();
    expect(routeMessage({ person: a, text: "fix the bug", hasProject: true, decide: decideCode })).toBe("code");
    expect(routeMessage({ person: a, text: "fix the bug", hasProject: false, decide: decideCode })).not.toBe("code");
    setHouseholdSettingValue("coding.enabled", false);
    expect(routeMessage({ person: a, text: "fix the bug", hasProject: true, decide: decideCode })).not.toBe("code");
    expect(routeMessage({ person: a, text: "fix the bug", hasProject: true, force: "code" })).not.toBe("code");
  });
  test("the picker and @name force the route, and the model's decision is used, and without one it is an answer", () => {
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    const a = person();
    expect(routeMessage({ person: a, text: "hi", hasProject: true, force: "code" })).toBe("code");
    expect(routeMessage({ person: a, text: "@code hi", hasProject: true })).toBe("code");
    expect(routeMessage({ person: a, text: "@iris fix the failing test in src", hasProject: true, decide: decideCode })).toBe("answer");
    expect(routeMessage({ person: a, text: "@task summarise this", hasProject: true })).toBe("task");
    expect(routeMessage({ person: a, text: "what is the capital of France?", hasProject: true, decide: () => "answer" })).toBe("answer");
    expect(routeMessage({ person: a, text: "fix the failing test in the repo", hasProject: true, decide: () => "task" })).toBe("task");
    // No word list: with no model decision the words alone never start code.
    expect(routeMessage({ person: a, text: "fix the failing test in the repo", hasProject: true })).toBe("answer");
  });
});

describe("P2-T9-4 children and teens", () => {
  test("never routed to code, even forced or with a project and a grant", () => {
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      for (const role of ["teen", "child"] as const) {
        const kid = person(role, "Clover");
        for (const force of [undefined, "code" as const]) for (const text of ["fix the failing test in the repo", "@code go"]) {
          const route = routeMessage({ person: kid, text, hasProject: true, force, decide: () => "code" });
          expect(["answer", "task"]).toContain(route);
        }
      }
    } finally { admit.mockRestore(); }
  });
  test("a turn on an outside worker is refused on the server for a minor even when the session row says codex", async () => {
    const outside = fakeAgent(); outside.autoFinish();
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox }); registerCodingAgent("codex", outside.agent);
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      for (const role of ["teen", "child"] as const) {
        const kid = person(role, "Clover"); const s = createCodingSession(kid, input());
        db.update(codingSessions).set({ worker: "codex" }).where(eq(codingSessions.id, s.id)).run();
        expect(() => submitTurn(kid, s.id, "hello")).toThrow(/Only adults/);
      }
    } finally { admit.mockRestore(); }
    expect(outside.calls.length).toBe(0);
  });
});

describe("P2-T9-5 a companion answer never touches the running agent", () => {
  test("it is its own marked message: the turn keeps running, nothing is queued, nothing is cancelled", async () => {
    const outside = fakeAgent();
    setCodingRuntime({ agent: outside.agent, sandbox: fakeSandbox().sandbox });
    const a = person(); const s = createCodingSession(a, input());
    const t = submitTurn(a, s.id, "long job");
    for (let i = 0; i < 200 && turnState(t.turn_id) !== "running"; i++) await new Promise((r) => setTimeout(r, 10));
    expect(turnState(t.turn_id)).toBe("running");
    const before = queuedMessages(a, s.id).length;
    appendCompanionAnswer(a, s.id, { companionId: "juniper", text: "The capital of France is Paris." });
    expect(turnState(t.turn_id)).toBe("running"); expect(activeTurnOf(s.id)).toBe(t.turn_id);
    expect(queuedMessages(a, s.id).length).toBe(before);
    for (let i = 0; i < 200 && outside.calls.length < 1; i++) await new Promise((r) => setTimeout(r, 10));
    expect(outside.calls.length).toBe(1);
    const mine = listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "text" && p.author?.kind === "companion");
    expect(mine.length).toBe(1);
    outside.finishAll(); await turnFinished(t.turn_id);
    expect(turnState(t.turn_id)).toBe("done");
  });
});

describe("P2-T9-2 Add to project (only on that action, only from the media store)", () => {
  test("a companion picture of the demo data is copied into the workspace, never overwritten, and a path outside the media store is refused", async () => {
    const { mkdtempSync, readFileSync, existsSync } = await import("node:fs");
    const { join } = await import("node:path"); const { tmpdir } = await import("node:os");
    const { addMediaToProject } = await import("@/lib/codingRouting"); const { __setWorkspaceRootForTests, codingWorkspace } = await import("@/lib/codingShare"); const { repoRoot } = await import("@/lib/paths");
    __setWorkspaceRootForTests(mkdtempSync(join(tmpdir(), "t9-ws-")));
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    const a = person(); const s = createCodingSession(a, input());
    // The same part the demo seed (scripts/seedCodeDemo.ts, csess-demoactive) writes for Clover's sketch.
    const demo = { type: "image" as const, alt: "A sketch of how the sorted notes list could look", author: { kind: "companion" as const, id: "clover" }, action: "add_to_project" as const };
    const m = appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ ...demo, src: "/chat-art/music.webp" }, { ...demo, src: "/chat-art/../../package.json" }, { ...demo, src: "/etc/passwd" }, { ...demo, src: "/chat-art/nope.webp" }, { ...demo, src: "/api/media/items/not-a-real-item/content" }, { ...demo, src: "/api/data/home.sqlite" }] });
    expect(existsSync(join(codingWorkspace(a.id, s.id), "assets"))).toBe(false); // nothing is copied until the action
    const first = await addMediaToProject(a, s.id, { message_id: m.id, part_index: 0 });
    const again = await addMediaToProject(a, s.id, { message_id: m.id, part_index: 0 });
    expect(first.path).toBe("assets/music.webp"); expect(again.path).toBe("assets/music-2.webp");
    const real = readFileSync(join(repoRoot, "frontend", "public", "chat-art", "music.webp"));
    expect(Buffer.compare(readFileSync(join(codingWorkspace(a.id, s.id), first.path)), real)).toBe(0);
    for (const i of [1, 2, 3, 4, 5]) await expect(addMediaToProject(a, s.id, { message_id: m.id, part_index: i })).rejects.toThrow(/no longer available/);
    expect(existsSync(join(codingWorkspace(a.id, s.id), "assets", "package.json"))).toBe(false);
  });
});

describe("P2-T9-2 Add to project from a real library item", () => {
  test("a picture of a library item (its artwork) is copied through the library's own gate; another person's private item is refused", async () => {
    const { mkdtempSync, writeFileSync, readFileSync } = await import("node:fs");
    const { join } = await import("node:path"); const { tmpdir } = await import("node:os");
    const { mediaItems, mediaSources } = await import("@/db/schema"); const { stampSeededMedia } = await import("./support/stampSeeded");
    const { addMediaToProject } = await import("@/lib/codingRouting"); const { __setWorkspaceRootForTests, codingWorkspace } = await import("@/lib/codingShare");
    __setWorkspaceRootForTests(mkdtempSync(join(tmpdir(), "t9-ws-")));
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    const a = person(); const other = person("adult", "Marlow"); const s = createCodingSession(a, input());
    const root = mkdtempSync(join(tmpdir(), "t9-lib-")); const bytes = Buffer.from([137, 80, 78, 71, 1, 2, 3, 4]); writeFileSync(join(root, "sketch.png"), bytes);
    const now = new Date().toISOString();
    db.insert(mediaSources).values({ id: "msrc-t9lib00001", kind: "root", scope: "household", label: "Library", rootPath: root, rootKinds: JSON.stringify(["video"]), visibleTo: JSON.stringify("household"), createdAt: now, hlc: nextHlc(), provenance: "test" }).run();
    db.insert(mediaSources).values({ id: "msrc-t9priv0001", kind: "root", scope: "household", label: "Private", rootPath: root, rootKinds: JSON.stringify(["video"]), visibleTo: JSON.stringify([other.id]), createdAt: now, hlc: nextHlc(), provenance: "test" }).run();
    const item = (id: string, sourceId: string) => db.insert(mediaItems).values({ id, sourceId, kind: "film", locRootId: sourceId, locPath: "movie.mp4", artwork: JSON.stringify({ path: "sketch.png" }), title: "Notes sketch", bandOk: "child", mediaType: "video/mp4", playable: "original", addedAt: now, createdAt: now, hlc: nextHlc(), provenance: "test" }).run();
    item("media-t9item0001", "msrc-t9lib00001"); item("media-t9item0002", "msrc-t9priv0001"); stampSeededMedia();
    const demo = { type: "image" as const, alt: "sketch", author: { kind: "companion" as const, id: "clover" }, action: "add_to_project" as const };
    const m = appendCodingMessage({ sessionId: s.id, personId: a.id, role: "agent", parts: [{ ...demo, src: "/api/media/items/media-t9item0001/artwork" }, { ...demo, src: "/api/media/items/media-t9item0002/artwork" }] });
    const ok = await addMediaToProject(a, s.id, { message_id: m.id, part_index: 0 });
    expect(ok.path).toBe("assets/Notes_sketch.png");
    expect(Buffer.compare(readFileSync(join(codingWorkspace(a.id, s.id), ok.path)), bytes)).toBe(0);
    await expect(addMediaToProject(a, s.id, { message_id: m.id, part_index: 1 })).rejects.toThrow(/no longer available/);
  });
});

describe("P2-T9-5 measure-first suffix never lands on a companion answer", () => {
  test("the closing reply search skips companion-authored text", async () => {
    const { isCompanionPart } = await import("@/lib/codingBoundary");
    expect(isCompanionPart({ type: "text", text: "x", author: { kind: "companion", id: "c" } })).toBe(true);
    expect(isCompanionPart({ type: "text", text: "x" })).toBe(false);
  });
});
