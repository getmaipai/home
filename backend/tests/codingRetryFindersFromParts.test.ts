// CODE-08 step 6b: the failure line (lastErrorStopCode) and Retry's text (lastUserText) may be served from the copy behind coding.read_from_parts (OFF by default).
// They decide the failure sentence and which message Retry runs again, so the copy serves them only when this session's compare is EQUAL at the moment of the read;
// a stale copy falls back to coding_messages and the answer is the true newest error stop and user text.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages } from "@/db/schema";
import * as settings from "@/lib/settings";
import { createCodingSession, getCodingSession, settleSessionsAtStartup, updateSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, lastErrorStopCode, lastUserText, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetPartsReadCountsForTests, codingReadFromPartsCounts, readLastErrorStopFromParts, readLastUserTextFromParts } from "@/lib/codingReadFromParts";
import { __setTurnPartsFaultForTests, writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { retryLastTurn, setCodingRuntime, turnFinished, type CodingAgent } from "@/lib/codingTurns";
import { CODING_FAILURE_COPY } from "@/lib/codingFailureCopy";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
let calls: string[];
beforeEach(() => {
  rig = startRig(); calls = []; __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(true); settings.setHouseholdSettingValue("coding.read_from_parts", false);
  const agent: CodingAgent = { runTurn: async ({ message }) => { calls.push(message); return { modelId: "m", text: "ok", usage: { input_tokens: 1, output_tokens: 1 } } as never; } } as CodingAgent;
  setCodingRuntime({ agent, sandbox: rig.sandbox.sandbox });
});
afterEach(() => { __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
const errStop = (code?: string): CodingPart => ({ type: "stopped", reason: "error", ...(code ? { code } : {}) });
const flag = (on: boolean) => settings.setHouseholdSettingValue("coding.read_from_parts", on);

/** Mirrors the copy from the source, as the write-through does for every message. */
function mirror(sessionId: string) { for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, sessionId)).all()) writeThroughCodingMessage(m.id); }
function session(messages: { role: "user" | "agent" | "system"; parts: CodingPart[] }[], state: "failed" | "idle" = "failed") {
  const actor = owner();
  const s = createCodingSession(actor, input());
  expect(ensureWorkspaceConversation(actor, s.id)).toBe(true);
  const ids = messages.map((m) => appendCodingMessage({ sessionId: s.id, personId: actor.id, role: m.role, parts: m.parts }).id);
  importCodingTranscript(actor, s.id); mirror(s.id);
  updateSession(s.id, { state });
  return { actor, id: s.id, ids };
}
/** Everything the two decisions produce, old function and reader side by side. */
const both = (actor: { id: string }, id: string) => JSON.stringify({ stop: readLastErrorStopFromParts(actor.id, id, actor as never), text: readLastUserTextFromParts(actor.id, id, actor as never) });
const truth = (actor: { id: string }, id: string) => JSON.stringify({ stop: lastErrorStopCode(actor.id, id), text: lastUserText(actor.id, id) });
/** A write that lands in coding_messages but whose copy write fails (what a lost write-through leaves behind): only the source moves. */
function sourceAppend(actorId: string, sessionId: string, role: "user" | "agent" | "system", parts: CodingPart[]) {
  __setTurnPartsFaultForTests(() => { throw new Error("copy write lost"); });
  try { return appendCodingMessage({ sessionId, personId: actorId, role, parts }); } finally { __setTurnPartsFaultForTests(null); }
}
const sourceOnly = (messageId: string, parts: CodingPart[]) => db.update(codingMessages).set({ parts: parts as never }).where(eq(codingMessages.id, messageId)).run();

describe("same answer flag off, on with an equal copy, on with a doubt", () => {
  test("an error stop after a user message: same code, same time, same text; the copy really served", () => {
    const { actor, id } = session([{ role: "user", parts: [text("fix it")] }, { role: "agent", parts: [text("trying"), errStop("lock_not_ready")] }]);
    const want = truth(actor, id);
    expect(JSON.parse(want).stop.code).toBe("lock_not_ready");
    expect(both(actor, id)).toBe(want);
    expect(codingReadFromPartsCounts().flagOff).toBeGreaterThanOrEqual(2);
    flag(true); __resetPartsReadCountsForTests();
    expect(both(actor, id)).toBe(want);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, reused: 1, notEqual: 0, incomplete: 0, gate: 0, failed: 0 });
    expect(getCodingSession(actor, id)!.failure).toBe(CODING_FAILURE_COPY.lock_not_ready);
  });
  test("a stopped part with no code reads as the code error, flag off and on", () => {
    const { actor, id } = session([{ role: "user", parts: [text("go")] }, { role: "agent", parts: [errStop()] }]);
    const want = truth(actor, id);
    expect(JSON.parse(want).stop.code).toBe("error");
    flag(true); expect(both(actor, id)).toBe(want);
  });
});

describe("hostile: a stale copy never decides the failure line or Retry", () => {
  test("a NEW error stop written to coding_messages only: the true newest error stop is returned, counted notEqual", () => {
    const { actor, id } = session([{ role: "user", parts: [text("fix it")] }, { role: "agent", parts: [errStop("unavailable")] }]);
    flag(true);
    expect(readLastErrorStopFromParts(actor.id, id, actor)!.code).toBe("unavailable");
    // Retry ran, failed again with another code; only the source has it.
    sourceAppend(actor.id, id, "agent", [errStop("feature_missing")]);
    __resetPartsReadCountsForTests();
    expect(readLastErrorStopFromParts(actor.id, id, actor)!.code).toBe("feature_missing");
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0 });
    expect(codingReadFromPartsCounts().notEqual + codingReadFromPartsCounts().incomplete).toBe(1);
    expect(getCodingSession(actor, id)!.failure).toBe(CODING_FAILURE_COPY.feature_missing);
  });
  test("a NEWER user message written to coding_messages only: Retry text is the true newest user text, and the failure line is gone", () => {
    const { actor, id } = session([{ role: "user", parts: [text("old ask")] }, { role: "agent", parts: [errStop("unavailable")] }]);
    flag(true);
    expect(readLastUserTextFromParts(actor.id, id, actor)).toBe("old ask");
    sourceAppend(actor.id, id, "user", [text("new ask")]);
    __resetPartsReadCountsForTests();
    expect(readLastUserTextFromParts(actor.id, id, actor)).toBe("new ask");
    expect(readLastErrorStopFromParts(actor.id, id, actor)).toBeNull();
    expect(codingReadFromPartsCounts().served).toBe(0);
  });
  test("an edited user message in the source only (copy stale): the source text, not the copy's", () => {
    const { actor, id, ids } = session([{ role: "user", parts: [text("copy says this")] }, { role: "agent", parts: [errStop("unavailable")] }]);
    flag(true);
    sourceOnly(ids[0]!, [text("source says this")]);
    expect(readLastUserTextFromParts(actor.id, id, actor)).toBe("source says this");
    expect(codingReadFromPartsCounts().notEqual).toBe(1);
  });
  test("retryLastTurn through the real route targets the true newest user message when the copy is stale", async () => {
    const { actor, id } = session([{ role: "user", parts: [text("first")] }, { role: "agent", parts: [errStop("unavailable")] }], "idle");
    flag(true);
    expect(readLastUserTextFromParts(actor.id, id, actor)).toBe("first");
    // A later user message and failure exist only in the source (a lost write-through).
    sourceAppend(actor.id, id, "user", [text("second")]);
    sourceAppend(actor.id, id, "agent", [errStop("unavailable")]);
    const again = retryLastTurn(actor, id); await turnFinished(again.turn_id); await settled();
    expect(calls).toEqual(["second"]);
  });
});

describe("a new user message after an error stop clears the failure line as before", () => {
  test("flag off, on equal and on stale all say no stop and the session wire has no kept failure once the session is idle after a good turn", () => {
    const { actor, id } = session([{ role: "user", parts: [text("a")] }, { role: "agent", parts: [errStop("unavailable")] }, { role: "user", parts: [text("b")] }], "idle");
    const want = truth(actor, id);
    expect(JSON.parse(want).stop).toBeNull();
    expect(both(actor, id)).toBe(want);
    flag(true); __resetPartsReadCountsForTests();
    expect(both(actor, id)).toBe(want);
    expect(codingReadFromPartsCounts().served).toBeGreaterThan(0);
    expect(getCodingSession(actor, id)!.failure).toBeNull();
  });
  test("a good agent reply after the stop clears it the same way", () => {
    const { actor, id } = session([{ role: "user", parts: [text("a")] }, { role: "agent", parts: [errStop("unavailable")] }, { role: "agent", parts: [text("done")] }], "idle");
    flag(true); expect(readLastErrorStopFromParts(actor.id, id, actor)).toBeNull();
    expect(readLastErrorStopFromParts(actor.id, id, actor)).toBe(lastErrorStopCode(actor.id, id));
  });
});

describe("the retry text is the old reader's text byte for byte", () => {
  const cases: [string, CodingPart[]][] = [
    ["multi-part, text first", [text("line one\n  two  \t\u00e9\u{1F600}"), text("second text part"), { type: "question", request_id: "creq-aaaa1111", question: "q?", options: ["a"] } as CodingPart]],
    ["non-text part first, text later", [{ type: "question", request_id: "creq-aaaa2222", question: "q?", options: ["a"] } as CodingPart, text("  later text  "), text("ignored")]],
    ["no text part at all", [{ type: "question", request_id: "creq-aaaa3333", question: "q?", options: ["a"] } as CodingPart]],
    ["empty text", [text("")]],
  ];
  for (const [name, parts] of cases) {
    test(name, () => {
      const { actor, id } = session([{ role: "user", parts }, { role: "agent", parts: [errStop("unavailable")] }]);
      const old = lastUserText(actor.id, id);
      flag(true); __resetPartsReadCountsForTests();
      const got = readLastUserTextFromParts(actor.id, id, actor);
      expect(got).toBe(old);
      // An absolute pin, so a change to the shared extraction cannot hide behind the old reader changing with it.
      expect(got).toBe(name === "multi-part, text first" ? "line one\n  two  \t\u00e9\u{1F600}" : name === "non-text part first, text later" ? "  later text  " : name === "empty text" ? "" : null);
      expect(JSON.stringify(got)).toBe(JSON.stringify(old));
      expect(codingReadFromPartsCounts().served).toBe(1);
    });
  }
});

describe("the session wire and the settle at startup use the copy reader", () => {
  test("flag on, a fresh tick: building the wire compares the session once (served), flag off it does not", async () => {
    const { actor, id } = session([{ role: "user", parts: [text("a")] }, { role: "agent", parts: [errStop("unavailable")] }]);
    flag(true); await settled(); __resetPartsReadCountsForTests();
    expect(getCodingSession(actor, id)!.failure).toBe(CODING_FAILURE_COPY.unavailable);
    expect(codingReadFromPartsCounts().served).toBe(1);
    flag(false); await settled(); __resetPartsReadCountsForTests();
    getCodingSession(actor, id);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, flagOff: 1 });
  });
  test("settleSessionsAtStartup keeps the code of the true newest stop, also with a stale copy", () => {
    const { actor, id } = session([{ role: "user", parts: [text("a")] }, { role: "agent", parts: [errStop("unavailable")] }], "failed");
    flag(true);
    sourceAppend(actor.id, id, "agent", [errStop("feature_missing")]);
    __resetPartsReadCountsForTests();
    settleSessionsAtStartup();
    const c = codingReadFromPartsCounts();
    expect([c.served, c.notEqual + c.incomplete]).toEqual([0, 1]);
    expect(lastErrorStopCode(actor.id, id)!.code).toBe("feature_missing");
  });
});

describe("empty and system-only sessions", () => {
  test("an empty session answers null and null, flag off and on", () => {
    const { actor, id } = session([]);
    expect(truth(actor, id)).toBe(JSON.stringify({ stop: null, text: null }));
    expect(both(actor, id)).toBe(truth(actor, id));
    flag(true); expect(both(actor, id)).toBe(truth(actor, id));
  });
  test("only system messages: no stop (newest is not an agent) and no user text", () => {
    const { actor, id } = session([{ role: "system", parts: [text("note")] }, { role: "system", parts: [errStop("unavailable")] }]);
    expect(truth(actor, id)).toBe(JSON.stringify({ stop: null, text: null }));
    flag(true); expect(both(actor, id)).toBe(truth(actor, id));
  });
  test("a system message newest after an agent stop hides the stop, as the old reader does", () => {
    const { actor, id } = session([{ role: "user", parts: [text("a")] }, { role: "agent", parts: [errStop("unavailable")] }, { role: "system", parts: [text("n")] }]);
    expect(lastErrorStopCode(actor.id, id)).toBeNull();
    flag(true); expect(readLastErrorStopFromParts(actor.id, id, actor)).toBeNull();
  });
});

describe("gate, fault and cost", () => {
  test("another person or no actor: the old answer, the copy is never reached", () => {
    const { actor, id } = session([{ role: "user", parts: [text("a")] }, { role: "agent", parts: [errStop("unavailable")] }]);
    flag(true); __resetPartsReadCountsForTests();
    expect(readLastErrorStopFromParts(actor.id, id, undefined)).toEqual(lastErrorStopCode(actor.id, id));
    expect(readLastUserTextFromParts(actor.id, id, undefined)).toBe("a");
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 0, flagOff: 0 });
  });
  test("a thrown settings read counts as off and the answer is the old one", () => {
    const { actor, id } = session([{ role: "user", parts: [text("a")] }, { role: "agent", parts: [errStop("unavailable")] }]);
    flag(true); __resetPartsReadCountsForTests();
    const real = settings.getHouseholdSettingValue;
    const spy = spyOn(settings, "getHouseholdSettingValue").mockImplementation(((k: string) => { if (k === "coding.read_from_parts") throw new Error("down"); return real(k as never); }) as never);
    try { expect(both(actor, id)).toBe(truth(actor, id)); } finally { spy.mockRestore(); }
    expect(codingReadFromPartsCounts().served).toBe(0);
  });
  test("flag off: the same statements as the old functions, per caller (the wire, Retry), and no people lookup added", () => {
    const { actor, id } = session([{ role: "user", parts: [text("a")] }, { role: "agent", parts: [errStop("unavailable")] }]);
    readLastErrorStopFromParts(actor.id, id, actor); // warm the settings cache
    const prepare = spyOn(sqlite, "prepare");
    try {
      prepare.mockClear(); lastErrorStopCode(actor.id, id); lastUserText(actor.id, id); const old = prepare.mock.calls.map((c) => String(c[0]));
      prepare.mockClear(); readLastErrorStopFromParts(actor.id, id, () => { throw new Error("who must not be called"); }); readLastUserTextFromParts(actor.id, id, actor);
      expect(prepare.mock.calls.map((c) => String(c[0]))).toEqual(old);
    } finally { prepare.mockRestore(); }
  });
  test("flag on: the failure line and Retry text in one tick compare once", () => {
    const { actor, id } = session([{ role: "user", parts: [text("a")] }, { role: "agent", parts: [errStop("unavailable")] }]);
    flag(true); __resetPartsReadCountsForTests();
    readLastErrorStopFromParts(actor.id, id, actor); readLastUserTextFromParts(actor.id, id, actor);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, reused: 1 });
  });
});
