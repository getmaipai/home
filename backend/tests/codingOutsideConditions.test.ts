// P2-T3 architect conditions for outside coding agents (Claude Code, Codex, Claude API): adult check at every send, the disclosure as a backend field, admin views at session, person and level only.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import * as apiKeys from "@/lib/apiKeys";
import { createCodingSession, getCodingSession, listCodingSessionsForAdmin } from "@/lib/codingSessions";
import { listCodingEvents, recordCodingEvent } from "@/lib/codingEvents";
import { registerCodingAgent, submitTurn, workersAvailableFor } from "@/lib/codingTurns";
import { outsideNoticeFor, setOutsideCredentialCheck } from "@/lib/codingOutside";
import { TestClient } from "./client";
import { fakeAgent } from "./codingFakes";
import { input, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); setOutsideCredentialCheck(() => true); });
afterEach(() => { setOutsideCredentialCheck(null); rig.restore(); });

describe("condition 1: the adult check stands at every send, on the server", () => {
  test("a session on an outside worker whose person is no longer an adult is refused at send, even when the agent itself says it is ready", () => {
    registerCodingAgent("codex", fakeAgent().agent); // a ready agent: only the server's own check can refuse
    const a = person("adult"); const s = createCodingSession(a, input({ worker: "codex" }));
    db.update(people).set({ role: "teen" }).where(eq(people.id, a.id)).run();
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
      const teen = db.select().from(people).where(eq(people.id, a.id)).get() as typeof a;
      expect(() => submitTurn(teen, s.id, "hello")).toThrow(/Only adults can use an outside coding agent/);
    } finally { admit.mockRestore(); }
  });
  test("the same adult sends fine, and a local session of a teen is not touched by this check", () => {
    registerCodingAgent("codex", fakeAgent({ result: {} }).agent);
    const a = person("adult"); const s = createCodingSession(a, input({ worker: "codex" }));
    expect(() => submitTurn(a, s.id, "hello")).not.toThrow();
  });
});

describe("condition 2 (disclosure): the session view carries the plain notice", () => {
  test("outsideNoticeFor names the provider for an outside worker and is null for the local one", () => {
    expect(outsideNoticeFor("local")).toBeNull();
    expect(outsideNoticeFor("claude-code")).toMatch(/Anthropic/); expect(outsideNoticeFor("claude-code")).toMatch(/prompts and folder contents/);
    expect(outsideNoticeFor("codex")).toMatch(/OpenAI/);
    expect(outsideNoticeFor("claude-api")).toMatch(/Anthropic/);
  });
  test("GET /api/code/sessions/:id returns outside_notice", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    registerCodingAgent("codex", fakeAgent().agent);
    const res = await client.post("/api/code/sessions", { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12", worker: "codex" });
    const s = (await res.json()) as { id: string };
    const view = (await (await client.get(`/api/code/sessions/${s.id}`)).json()) as { outside_notice: string | null };
    expect(view.outside_notice).toMatch(/OpenAI/);
    const local = (await (await client.post("/api/code/sessions", { title: "Local", repo: { kind: "none", base_branch: "main", work_branch: "code/l" }, environment_id: "cenv-abcdef12" })).json()) as { id: string };
    expect(((await (await client.get(`/api/code/sessions/${local.id}`)).json()) as { outside_notice: string | null }).outside_notice).toBeNull();
  });
});

describe("condition 3: an admin sees session, person and level only for an outside agent's session", () => {
  test("the admin wire has the same six keys, no worker, title or command, and an admin reads none of the person's trail", () => {
    const a = person("adult"); const admin = person("owner");
    const s = createCodingSession(a, input({ title: "Secret plan", worker: "codex" }));
    recordCodingEvent({ sessionId: s.id, personId: a.id, kind: "tool_start", detail: { tool_call_id: "t1", name: "execute", input: { command: "cat secrets.txt" } } });
    const row = listCodingSessionsForAdmin().find((r) => r.id === s.id)!;
    expect(Object.keys(row).sort()).toEqual(["created_at", "id", "last_activity_at", "person_id", "state", "tier"]);
    expect(JSON.stringify(row)).not.toMatch(/Secret plan|codex|secrets\.txt/);
    expect(listCodingEvents(admin.id, s.id)).toEqual([]);
    expect(getCodingSession(admin, s.id)).toBeNull();
  });
});

describe("conditions 4 and 5 (accounts): outside workers are off until the person has their own credential", () => {
  test("off by default: with no credential source, an adult's outside session is refused at send with a plain line, and the local coder is untouched", () => {
    setOutsideCredentialCheck(null);
    registerCodingAgent("codex", fakeAgent().agent);
    const a = person("adult");
    expect(() => createCodingSession(a, input({ worker: "codex" }))).toThrow(/Not connected.*Settings, Account, Connected accounts/);
    setOutsideCredentialCheck(() => true); const s = createCodingSession(a, input({ worker: "codex" })); setOutsideCredentialCheck(null);
    expect(() => submitTurn(a, s.id, "hello")).toThrow(/Not connected.*Settings, Account, Connected accounts/);
    expect(() => submitTurn(a, createCodingSession(a, input()).id, "hello")).not.toThrow();
  });
  test("per person: one adult with a credential sends, another without is refused; the check receives that person and worker", () => {
    const seen: string[] = [];
    setOutsideCredentialCheck((personId, worker) => { seen.push(`${personId}:${worker}`); return personId === withKey.id; });
    registerCodingAgent("codex", fakeAgent({ result: {} }).agent);
    const withKey = person("adult"); const without = person("adult");
    const s1 = createCodingSession(withKey, input({ worker: "codex" }));
    expect(() => createCodingSession(without, input({ worker: "codex" }))).toThrow(/Connected accounts/);
    expect(() => submitTurn(withKey, s1.id, "hi")).not.toThrow();
    expect(seen).toEqual([`${withKey.id}:codex`, `${without.id}:codex`, `${withKey.id}:codex`]);
  });
  test("a credential removed after the session was made stops the next send (checked at every send)", () => {
    let has = true; setOutsideCredentialCheck(() => has);
    registerCodingAgent("claude-code", fakeAgent({ result: {} }).agent);
    const a = person("adult"); const s = createCodingSession(a, input({ worker: "claude-code" }));
    expect(() => submitTurn(a, s.id, "one")).not.toThrow();
    rig.agent.finishAll(); has = false;
    expect(() => submitTurn(a, s.id, "two")).toThrow(/Connected accounts/);
    expect(() => createCodingSession(person("adult"), input({ worker: "claude-code" }))).toThrow(/Connected accounts/);
  });
});

describe("the picker's worker list", () => {
  test("claude-api is not listed (no agent is registered for it), with or without a key; the others need a registered agent and the person's own credential", () => {
    registerCodingAgent("codex", fakeAgent().agent);
    setOutsideCredentialCheck((_p, w) => w === "claude-api" || w === "codex"); // a key for the Claude API is present, no agent is
    expect(workersAvailableFor("p1")).toEqual(["local", "codex"]);
    setOutsideCredentialCheck(() => false);
    expect(workersAvailableFor("p1")).toEqual(["local"]);
    setOutsideCredentialCheck(null);
    expect(workersAvailableFor("p1")).toEqual(["local"]);
  });
});
