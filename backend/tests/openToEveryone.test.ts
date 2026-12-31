// The timed "open to everyone" phrase: a known grown-up opens a robot; guests get chat and general facts only; it ends by itself.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetOpenToEveryoneForTests, isOpenToEveryone, openToEveryone, OPEN_MS } from "@/lib/openToEveryone";
import { createEntity } from "@/lib/entities";
import { createRelationship } from "@/lib/relationships";
import { setValue } from "@/lib/settings";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import * as robotVision from "@/lib/robotVision";
import * as voiceMatch from "@/lib/voiceMatch";
import { DEVICE_PEOPLE_GATE_KEY } from "@/settings/peopleGateKeys";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => { resetDb(); __resetOpenToEveryoneForTests(); });
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); __resetOpenToEveryoneForTests(); __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

async function setup() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  const { deviceId } = issueDeviceToken(owner.id, "robot", "Rivet");
  return { owner, deviceId };
}

async function say(deps: ReturnType<typeof makeDuplexDeps>, voice: "agree" | null, line: string) {
  spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue(voice as never));
  await deps.safetyFirstGate!({ text: line, clip: new Float32Array(16000) });
  return deps.robotCommand?.(line) ?? null;
}

/** One unrecognized robot turn; returns what the model was sent. */
async function guestTurn(owner: PersonRow, deviceId: string) {
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const seen: ChatCompletionRequest[] = [];
  const stub = startStubLlmServer(0, { scriptedChatReply: (request) => { seen.push(request); return "Okay."; } });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  try {
    expect((await runTurnNext(owner, "robot", "my plants need water tomorrow, please sort it out", { deviceId })).ok).toBe(true);
    return JSON.stringify(seen.map((r) => r.messages));
  } finally { await stub.stop(); }
}

/** The policy decision on a tool an unrecognized robot speaker's turn asked for. */
async function allowed(owner: PersonRow, deviceId: string, tool: string) {
  const state = { actor: owner, context: [], outcomes: [], crisis: false, temporary: false, background: false, surface: "robot", deviceId, speakerEvidence: null, utterance: "water the plants", turnId: "turn-test" };
  const result = await policyNode(state as never, { calls: [{ tool, args: { text: "water the plants" }, id: "c" }] } as never, new AbortController().signal);
  return result.output.entries[0]!.decision as { allow: boolean; reason?: string };
}

describe("open to everyone", () => {
  test("only a grown-up known by voice opens it, and it ends by itself after three hours (plan P50)", async () => {
    const { owner, deviceId } = await setup();
    const deps = makeDuplexDeps(owner, undefined, deviceId);
    expect((await say(deps, null, "Rivet, open to everyone"))?.say).toContain("grown-up");
    expect(isOpenToEveryone(deviceId)).toBe(false);
    expect((await say(deps, "agree", "Rivet, open to everyone"))?.say).toContain("three hours");
    expect(isOpenToEveryone(deviceId)).toBe(true);
    expect(isOpenToEveryone(deviceId, Date.now() + OPEN_MS + 1)).toBe(false);
  });

  test("while open, the people gate stands aside and a guest cannot change the robot's controls (plan P50)", async () => {
    const { owner, deviceId } = await setup();
    setValue(owner, `device:${deviceId}`, DEVICE_PEOPLE_GATE_KEY, true);
    const deps = makeDuplexDeps(owner, undefined, deviceId);
    spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue(null as never));
    const line = { text: "Rivet, lower your volume", clip: new Float32Array(16000) };
    expect(await deps.safetyFirstGate!(line)).toBe("drop");
    openToEveryone(deviceId);
    expect(await deps.safetyFirstGate!(line)).not.toBe("drop");
    expect(deps.robotCommand?.(line.text) ?? null).toBeNull();
  });

  test("a guest turn while open gets no household names and no household tools (plan P50)", async () => {
    const { owner, deviceId } = await setup();
    expect(createEntity(owner, { kind: "person", name: "Marigold", scope: "household" }).ok).toBe(true);
    expect(await guestTurn(owner, deviceId)).toContain("Marigold");
    openToEveryone(deviceId);
    const prompt = await guestTurn(owner, deviceId);
    expect(prompt).not.toContain("Marigold");
    for (const tool of ["remind", "remember", "recall", "house", "mail"]) expect(await allowed(owner, deviceId, tool)).toMatchObject({ allow: false, reason: "not_available" });
  });

  test("a guest turn while open gets none of the household's earlier conversation (plan P50)", async () => {
    const { owner, deviceId } = await setup();
    __resetLlmSupervisorForTests();
    const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
    const seen: ChatCompletionRequest[] = [];
    const stub = startStubLlmServer(0, { scriptedChatReply: (request) => { seen.push(request); return "Okay."; } });
    process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
    try {
      const first = await runTurnNext(owner, "robot", "the spare key is under the blue flowerpot", { deviceId, speakerEvidence: { person: owner.id, basis: "voice", level: "confirmed" } });
      if (!first.ok || first.kind !== "immediate") throw new Error("expected a reply");
      openToEveryone(deviceId);
      seen.length = 0;
      expect((await runTurnNext(owner, "robot", "what did they just say", { deviceId, conversationId: first.value.conversation_id })).ok).toBe(true);
      expect(seen.length).toBeGreaterThan(0);
      expect(JSON.stringify(seen.map((r) => r.messages))).not.toContain("flowerpot");
    } finally { await stub.stop(); }
  });

  test("an unrecognized speaker's camera line carries no family links, open or not (plan P50)", async () => {
    const { owner, deviceId } = await setup();
    const camera = spyOn(robotVision, "robotSceneBlock");
    spies.push(camera);
    await guestTurn(owner, deviceId);
    expect(camera.mock.calls.length).toBeGreaterThan(0);
    expect(camera.mock.calls.every((call) => call[4] === undefined)).toBe(true);
  });

  test("an unrecognized speaker naming someone gets no relative label (plan P50)", async () => {
    const { owner, deviceId } = await setup();
    const self = createEntity(owner, { kind: "person", name: "Sage", account_person_id: owner.id }).value!.id;
    const other = createEntity(owner, { kind: "person", name: "Marigold", scope: "household" }).value!.id;
    expect(createRelationship(owner, { type: "sibling_of", from_id: self, to_id: other, source: "stated", stated_by_person_id: owner.id, scope: "household" }).ok).toBe(true);
    __resetLlmSupervisorForTests();
    const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
    const seen: ChatCompletionRequest[] = [];
    const stub = startStubLlmServer(0, { scriptedChatReply: (request) => { seen.push(request); return "Okay."; } });
    process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
    try {
      const ask = async (speakerEvidence?: { person: string; basis: "voice"; level: "confirmed" }) => {
        seen.length = 0;
        expect((await runTurnNext(owner, "robot", "is Marigold coming over today", { deviceId, ...(speakerEvidence ? { speakerEvidence } : {}) })).ok).toBe(true);
        return JSON.stringify(seen.map((r) => r.messages));
      };
      // The unrecognized turn goes first: a later turn in one conversation replays the earlier turns' context.
      expect(await ask()).not.toContain("your sibling");
      expect(await ask({ person: owner.id, basis: "voice", level: "confirmed" })).toContain("your sibling");
    } finally { await stub.stop(); }
  });
});
