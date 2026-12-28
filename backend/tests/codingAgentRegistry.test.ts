// P2-T3 stage A: the agent registry (a map keyed by worker id), the session's worker, and the spec stream events an agent emits.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as apiKeys from "@/lib/apiKeys";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { createCodingSession, getCodingSession } from "@/lib/codingSessions";
import { listCodingEvents } from "@/lib/codingEvents";
import { listCodingMessages } from "@/lib/codingTranscript";
import { codingQueueProvider, __resetCodingTurnsForTests, getCodingAgent, listCodingAgents, registerCodingAgent, setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { resetDb } from "./reset-db";
import { fakeAgent, fakeSandbox } from "./codingFakes";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import type { PersonRow } from "@/types";

const ENV = "cenv-abcdef12";
const input = (worker?: "local" | "claude-code" | "codex" | "claude-api") => ({ title: "Task", repo: { kind: "none" as const, base_branch: "main", work_branch: "code/x" }, environment_id: ENV, ...(worker ? { worker } : {}) });
function person(): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Willow", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
let restore: () => void = () => undefined;
beforeEach(() => {
  resetDb(); restore = isolateQueueProvidersForTests(); __resetCodingTurnsForTests();
  setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null);
  registerQueueProvider(codingQueueProvider); setOutsideCredentialCheck(() => true);
});
afterEach(() => { setOutsideCredentialCheck(null); restore(); __resetCodingTurnsForTests(); });

describe("the agent registry", () => {
  test("setCodingRuntime puts the agent on worker local and the computer agent on computer; register, get and list work", () => {
    const local = fakeAgent(); const computer = fakeAgent(); const extra = fakeAgent();
    setCodingRuntime({ agent: local.agent, computerAgent: computer.agent, sandbox: fakeSandbox().sandbox });
    expect(getCodingAgent("local")).toBe(local.agent);
    expect(getCodingAgent("computer")).toBe(computer.agent);
    expect(getCodingAgent("codex")).toBeUndefined();
    registerCodingAgent("codex", extra.agent);
    expect(getCodingAgent("codex")).toBe(extra.agent);
    expect(listCodingAgents().sort()).toEqual(["codex", "computer", "local"]);
  });
  test("a runtime reset clears every registered agent", () => {
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    registerCodingAgent("codex", fakeAgent().agent);
    setCodingRuntime(null);
    expect(listCodingAgents()).toEqual([]);
  });
});

describe("a session records its worker and its turns go to that worker's agent", () => {
  test("no worker means local; the stored worker comes back on the record", () => {
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    const a = person();
    expect(createCodingSession(a, input()).worker ?? "local").toBe("local");
    const s = createCodingSession(a, input("codex"));
    expect(s.worker).toBe("codex");
    expect(getCodingSession(a, s.id)?.worker).toBe("codex");
  });
  test("a fake agent registered as claude-code runs that session's turn; the local agent does not", async () => {
    const local = fakeAgent(); const outside = fakeAgent();
    setCodingRuntime({ agent: local.agent, sandbox: fakeSandbox().sandbox });
    registerCodingAgent("claude-code", outside.agent);
    local.autoFinish(); outside.autoFinish();
    const a = person(); const s = createCodingSession(a, input("claude-code"));
    const t = submitTurn(a, s.id, "hello");
    await turnFinished(t.turn_id);
    expect(outside.calls.length).toBe(1); expect(local.calls.length).toBe(0);
    const l = createCodingSession(a, input());
    await turnFinished(submitTurn(a, l.id, "hi").turn_id);
    expect(local.calls.length).toBe(1);
  });
  test("a minor who passes Coding admission still never starts a session on an outside worker (the create-time check, not the admission gate)", () => {
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    // The admission gate is bypassed on purpose (a minor with a Coding grant), so only the create-time worker check can refuse.
    const admit = spyOn(apiKeys, "codeAdmission").mockReturnValue("ok");
    try {
    for (const role of ["teen", "child"] as const) {
      const id = newPersonId(); const at = new Date().toISOString();
      const kid = db.insert(people).values({ id, displayName: "Clover", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
      // Proof the admission gate lets this person in: a local session is created.
      expect(createCodingSession(kid, input()).id).toMatch(/^csess-/);
      for (const worker of ["claude-code", "codex"] as const) expect(() => createCodingSession(kid, input(worker))).toThrow(/Only adults can use an outside coding agent/);
    }
    } finally { admit.mockRestore(); }
  });
  test("a worker with no registered agent is refused in plain words before anything is queued", () => {
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox });
    const a = person(); const s = createCodingSession(a, input("codex"));
    expect(() => submitTurn(a, s.id, "hello")).toThrow(/not set up|not available|not installed/i);
  });
});

describe("agents emit spec stream events", () => {
  test("host.stream records the typed kinds on the audit trail and text_delta lands in the transcript; a malformed body is dropped", async () => {
    const agent = fakeAgent({
      script: async (host) => {
        host.stream?.({ kind: "text_delta", detail: { text: "Hello " } });
        host.stream?.({ kind: "text_delta", detail: { text: "there" } });
        host.stream?.({ kind: "tool_start", detail: { tool_call_id: "t1", name: "bash", input: { command: "ls" } } });
        host.stream?.({ kind: "tool_end", detail: { tool_call_id: "t1", status: "ok", exit_code: 0 } });
        host.stream?.({ kind: "usage", detail: { input_tokens: 3, output_tokens: 4 } } as never);
        host.stream?.({ kind: "tool_start", detail: { nope: true } } as never);
      },
    });
    setCodingRuntime({ agent: agent.agent, sandbox: fakeSandbox().sandbox }); agent.autoFinish();
    const a = person(); const s = createCodingSession(a, input());
    await turnFinished(submitTurn(a, s.id, "go").turn_id);
    const kinds = listCodingEvents(a.id, s.id).map((e) => e.kind);
    expect(kinds.filter((k) => k === "tool_start").length).toBe(1);
    expect(kinds).toContain("tool_end"); expect(kinds).toContain("usage");
    expect(kinds).not.toContain("text_delta");
    const text = listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
    expect(text).toContain("Hello there");
  });
});
