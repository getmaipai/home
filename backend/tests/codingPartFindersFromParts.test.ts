// CODE-08 step 6a: the question and review finders may be served from the copy (conversation_turn_parts) behind coding.read_from_parts (OFF by default).
// They decide state (needs_you, a pending question, a review card), so the copy serves them only when this session's compare is EQUAL in the same synchronous
// block as the read. Every caller must get the same list (order, message ids, fields) flag off, flag on with an equal copy, and flag on with any doubt.
// Cost class: flag on and equal is one coding_messages read plus one parts join plus the compare per call (the old finder is one full read per call).
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages, conversationTurnParts, conversations, people } from "@/db/schema";
import * as transcript from "@/lib/codingTranscript";
import * as settings from "@/lib/settings";
import { createCodingSession, getCodingSession, updateSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetPartsReadCountsForTests, __setPartsReadFaultForTests, codingReadFromPartsCounts, readQuestionPartsFromParts, readReviewPartsFromParts } from "@/lib/codingReadFromParts";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { answerQuestion } from "@/lib/codingTurns";
import { assertReviewWaiting, markReviewDone } from "@/lib/codingBridge";
import { runCodeTool } from "@/lib/coding/chatTool";
import type { PersonRow } from "@/types";
import { input, owner, person, settled, startRig } from "./codingRig";
import { listCodingSessions, getSessionRow } from "@/lib/codingSessions";
import { runRetention, tombstoneConversation } from "@/lib/conversationHistory";
import { erasePersonData } from "@/lib/personLifecycle";
import { conversationTurns } from "@/db/schema";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(true); settings.setHouseholdSettingValue("coding.read_from_parts", false); });
afterEach(() => { __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
const flag = (on: boolean) => settings.setHouseholdSettingValue("coding.read_from_parts", on);
const q = (id: string, answered?: string): CodingPart => ({ type: "question", request_id: id, question: `Which one, ${id}?`, options: ["a", "b"], ...(answered === undefined ? {} : { answered }) });
const rv = (id: string, done?: boolean): CodingPart => ({ type: "review", request_id: id, summary: `look at ${id}`, ...(done === undefined ? {} : { done }) });

/** Two questions (the older answered), two reviews (the older done), in three agent messages with text between. */
function seeded() {
  const actor = owner();
  const session = createCodingSession(actor, input());
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("start")] });
  const m1 = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("one"), q("creq-aaaa1111", "yes"), rv("creq-bbbb1111", true)] });
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go on")] });
  const m2 = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("two"), q("creq-aaaa2222"), rv("creq-bbbb2222")] });
  importCodingTranscript(actor, session.id);
  for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, session.id)).all()) writeThroughCodingMessage(m.id);
  updateSession(session.id, { state: "needs_you" });
  return { actor, session, m1, m2 };
}
const copyRow = (messageId: string) => db.select().from(conversationTurnParts).where(eq(conversationTurnParts.messageId, messageId)).get()!;
const snapshot = (actor: PersonRow, sessionId: string) => JSON.stringify({
  questions: readQuestionPartsFromParts(actor.id, sessionId, actor), reviews: readReviewPartsFromParts(actor.id, sessionId, actor),
  wire: getCodingSession(actor, sessionId),
});
const chatStatus = async (actor: PersonRow, sessionId: string) => JSON.stringify((await runCodeTool({ actor, args: { action: "status", session_id: sessionId }, callId: "c1", allowed: true, approved: false, tainted: false })).result);

describe("the finders return the same list flag off, on with an equal copy, and on with a copy in doubt", () => {
  test("same rows, order, message ids and fields; the copy really served when equal", () => {
    const { actor, session, m1, m2 } = seeded();
    const old = { q: transcript.listQuestionParts(actor.id, session.id), r: transcript.listReviewParts(actor.id, session.id) };
    expect(old.q.map((r) => [r.messageId, r.part.request_id])).toEqual([[m1.id, "creq-aaaa1111"], [m2.id, "creq-aaaa2222"]]);
    const off = snapshot(actor, session.id);
    expect(codingReadFromPartsCounts().flagOff).toBeGreaterThan(0);
    flag(true);
    __resetPartsReadCountsForTests();
    expect(JSON.stringify(readQuestionPartsFromParts(actor.id, session.id, actor))).toBe(JSON.stringify(old.q));
    expect(JSON.stringify(readReviewPartsFromParts(actor.id, session.id, actor))).toBe(JSON.stringify(old.r));
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, reused: 1, notEqual: 0, incomplete: 0, gate: 0, failed: 0 });
    expect(snapshot(actor, session.id)).toBe(off);
    // The parts of each row are the whole message's parts, as the callers write them back.
    expect(readQuestionPartsFromParts(actor.id, session.id, actor)[0]!.parts.length).toBe(3);
  });
  test("waiting_reason, the chat tool status line and the review count are identical in all three states", async () => {
    const { actor, session } = seeded();
    const off = { snap: snapshot(actor, session.id), tool: await chatStatus(actor, session.id) };
    expect(getCodingSession(actor, session.id)!.waiting_reason).toBe("Which one, creq-aaaa2222?");
    expect(off.tool).toContain("needs you: a question");
    flag(true);
    __resetPartsReadCountsForTests();
    expect(snapshot(actor, session.id)).toBe(off.snap);
    expect(await chatStatus(actor, session.id)).toBe(off.tool);
    expect(codingReadFromPartsCounts().served).toBeGreaterThan(0);
    row0Tamper(session.id);
    __resetPartsReadCountsForTests();
    expect(snapshot(actor, session.id)).toBe(off.snap);
    expect(await chatStatus(actor, session.id)).toBe(off.tool);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0 });
    expect(codingReadFromPartsCounts().notEqual).toBeGreaterThan(0);
  });
  function row0Tamper(sessionId: string) {
    const r = db.select().from(conversationTurnParts).all().find((x) => db.select().from(codingMessages).where(eq(codingMessages.id, x.messageId)).get()?.sessionId === sessionId && x.role === "agent")!;
    db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, r.id)).run();
  }
  test("a tampered copy falls back counted notEqual and the old rows answer: the tampered text is never a question", () => {
    const { actor, session } = seeded();
    const old = JSON.stringify(transcript.listQuestionParts(actor.id, session.id));
    row0Tamper(session.id);
    flag(true);
    expect(JSON.stringify(readQuestionPartsFromParts(actor.id, session.id, actor))).toBe(old);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1 });
  });
  test("a message the copy never took falls back counted incomplete", () => {
    const { actor, session, m2 } = seeded();
    const old = JSON.stringify(transcript.listReviewParts(actor.id, session.id));
    db.delete(conversationTurnParts).where(eq(conversationTurnParts.id, copyRow(m2.id).id)).run();
    flag(true);
    expect(JSON.stringify(readReviewPartsFromParts(actor.id, session.id, actor))).toBe(old);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, incomplete: 1 });
  });
  test("a read that throws falls back counted failed; a flag read that throws counts as off", () => {
    const { actor, session } = seeded();
    const old = JSON.stringify(transcript.listQuestionParts(actor.id, session.id));
    flag(true);
    __setPartsReadFaultForTests(() => { throw new Error("disk full"); });
    expect(JSON.stringify(readQuestionPartsFromParts(actor.id, session.id, actor))).toBe(old);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, failed: 1 });
    __resetPartsReadCountsForTests();
    const real = settings.getHouseholdSettingValue;
    const spy = spyOn(settings, "getHouseholdSettingValue").mockImplementation(((key: string) => { if (key === "coding.read_from_parts") throw new Error("settings down"); return real(key as never); }) as never);
    try { expect(JSON.stringify(readQuestionPartsFromParts(actor.id, session.id, actor))).toBe(old); } finally { spy.mockRestore(); }
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, failed: 1 });
  });
  test("no chat of its own (the gate says no), a demoted owner and another person: the old answer, never the copy", () => {
    const { actor, session } = seeded();
    const old = JSON.stringify(transcript.listQuestionParts(actor.id, session.id));
    flag(true);
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run();
    const teen = db.select().from(people).where(eq(people.id, actor.id)).get()! as PersonRow;
    expect(JSON.stringify(readQuestionPartsFromParts(actor.id, session.id, teen))).toBe(old);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 1 });
    db.update(people).set({ role: "owner" }).where(eq(people.id, actor.id)).run();
    db.update(conversations).set({ codingSessionId: null }).where(eq(conversations.codingSessionId, session.id)).run();
    __resetPartsReadCountsForTests();
    expect(JSON.stringify(readQuestionPartsFromParts(actor.id, session.id, actor))).toBe(old);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 1 });
    // A caller with no person row, or one that is not the session's person, never reaches the copy at all.
    __resetPartsReadCountsForTests();
    expect(JSON.stringify(readQuestionPartsFromParts(actor.id, session.id, undefined))).toBe(old);
    expect(JSON.stringify(readQuestionPartsFromParts(actor.id, session.id, person("adult")))).toBe(old);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 0, flagOff: 0 });
  });
});

describe("hostile: an answer lands between two finder calls", () => {
  test("served from the copy while waiting, then the real write path answers it: the next call never returns the question as unanswered", () => {
    const { actor, session, m2 } = seeded();
    flag(true);
    const before = readQuestionPartsFromParts(actor.id, session.id, actor).filter((r) => r.part.answered === undefined);
    expect(before.map((r) => r.part.request_id)).toEqual(["creq-aaaa2222"]);
    expect(codingReadFromPartsCounts().served).toBe(1);
    replaceCodingMessageParts(actor.id, m2.id, before[0]!.parts.map((p) => (p.type === "question" ? { ...p, answered: "b" } : p)));
    const after = readQuestionPartsFromParts(actor.id, session.id, actor);
    expect(after.filter((r) => r.part.answered === undefined)).toEqual([]);
    expect(after.at(-1)!.part.answered).toBe("b");
    expect(codingReadFromPartsCounts().served).toBe(2);
    expect(getCodingSession(actor, session.id)!.waiting_reason).not.toBe("Which one, creq-aaaa2222?");
  });
  test("the same for a review card marked done through the real route functions", () => {
    const { actor, session } = seeded();
    flag(true);
    expect(() => assertReviewWaiting(actor.id, session.id, "creq-bbbb2222")).not.toThrow();
    markReviewDone(actor.id, session.id, "creq-bbbb2222");
    expect(() => assertReviewWaiting(actor.id, session.id, "creq-bbbb2222")).toThrow("already marked reviewed");
    expect(readReviewPartsFromParts(actor.id, session.id, actor).every((r) => r.part.done === true)).toBe(true);
    expect(codingReadFromPartsCounts().served).toBeGreaterThan(0);
  });
  test("the source says answered but the copy write was lost (stale copy): the finder falls back, counted, and shows answered", () => {
    const { actor, session, m2 } = seeded();
    flag(true);
    expect(readQuestionPartsFromParts(actor.id, session.id, actor).filter((r) => r.part.answered === undefined).length).toBe(1);
    // Only the source moves: this is what a failed write-through leaves behind.
    db.update(codingMessages).set({ parts: [text("two"), q("creq-aaaa2222", "b"), rv("creq-bbbb2222")] }).where(eq(codingMessages.id, m2.id)).run();
    __resetPartsReadCountsForTests();
    const after = readQuestionPartsFromParts(actor.id, session.id, actor);
    expect(after.filter((r) => r.part.answered === undefined)).toEqual([]);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1 });
    expect(getCodingSession(actor, session.id)!.waiting_reason).toBeNull();
  });
  test("a stale copy never hides a NEW question either: the source gained one, the copy did not", () => {
    const { actor, session, m2 } = seeded();
    flag(true);
    db.update(codingMessages).set({ parts: [text("two"), q("creq-aaaa2222"), q("creq-aaaa3333"), rv("creq-bbbb2222")] }).where(eq(codingMessages.id, m2.id)).run();
    __resetPartsReadCountsForTests();
    const open = readQuestionPartsFromParts(actor.id, session.id, actor).filter((r) => r.part.answered === undefined).map((r) => r.part.request_id);
    expect(open).toEqual(["creq-aaaa2222", "creq-aaaa3333"]);
    expect(codingReadFromPartsCounts().notEqual).toBe(1);
  });
});

describe("the answerQuestion caller", () => {
  test("unknown, already answered and a real answer behave the same flag off and on", async () => {
    const run = async (on: boolean) => {
      flag(on);
      const { actor, session } = seeded();
      const e = (fn: () => unknown) => { try { fn(); return "ok"; } catch (x) { return (x as Error).message; } };
      const out = [e(() => answerQuestion(actor, session.id, "creq-nope0000", "x")), e(() => answerQuestion(actor, session.id, "creq-aaaa1111", "x"))];
      out.push(e(() => answerQuestion(actor, session.id, "creq-aaaa2222", "b")));
      await settled();
      out.push(e(() => answerQuestion(actor, session.id, "creq-aaaa2222", "again")));
      const answered = transcript.listQuestionParts(actor.id, session.id).map((r) => [r.part.request_id, r.part.answered]);
      return JSON.stringify({ out, answered });
    };
    const off = await run(false);
    const on = await run(true);
    expect(on).toBe(off);
    expect(off).toContain("already answered");
  });
});

describe("cost class and the old finders' arguments", () => {
  test("flag off calls the old finders with the same arguments; flag on and equal does not; not equal does, once", () => {
    const { actor, session } = seeded();
    const sq = spyOn(transcript, "listQuestionParts"); const sr = spyOn(transcript, "listReviewParts"); const sl = spyOn(transcript, "listCodingMessages");
    try {
      readQuestionPartsFromParts(actor.id, session.id, actor); readReviewPartsFromParts(actor.id, session.id, actor);
      expect(sq.mock.calls).toEqual([[actor.id, session.id]]);
      expect(sr.mock.calls).toEqual([[actor.id, session.id]]);
      flag(true);
      sq.mockClear(); sr.mockClear(); sl.mockClear();
      readQuestionPartsFromParts(actor.id, session.id, actor);
      expect(sq.mock.calls.length + sr.mock.calls.length + sl.mock.calls.length).toBe(0);
      row0(session.id); __resetPartsReadCountsForTests(); flag(true);
      readQuestionPartsFromParts(actor.id, session.id, actor);
      expect(sl.mock.calls).toEqual([[actor.id, session.id]]);
    } finally { sq.mockRestore(); sr.mockRestore(); sl.mockRestore(); }
  });
  function row0(sessionId: string) {
    const r = db.select().from(conversationTurnParts).all().find((x) => db.select().from(codingMessages).where(eq(codingMessages.id, x.messageId)).get()?.sessionId === sessionId && x.role === "agent")!;
    db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, r.id)).run();
  }
});

describe("cost: flag off adds no query; flag on compares once per session per tick", () => {
  const peopleQueries = (prepare: { mock: { calls: unknown[][] } }) => prepare.mock.calls.filter(([sql]) => /from "people"/i.test(String(sql))).length;
  function manyNeedsYou(n: number) {
    const actor = owner();
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const s = createCodingSession(actor, input({ title: `Session ${i}` }));
      expect(ensureWorkspaceConversation(actor, s.id)).toBe(true);
      appendCodingMessage({ sessionId: s.id, personId: actor.id, role: "agent", parts: [text("hi"), q(`creq-cccc${String(i).padStart(4, "0")}`)] });
      importCodingTranscript(actor, s.id);
      updateSession(s.id, { state: "needs_you" });
      ids.push(s.id);
    }
    return { actor, ids };
  }
  test("flag off: a list of 20 needs_you sessions runs the same statements as 20 idle ones, and the same people queries as the old finders (none added)", () => {
    const { actor, ids } = manyNeedsYou(20);
    const prepare = spyOn(sqlite, "prepare");
    try {
      for (const id of ids) updateSession(id, { state: "idle" });
      prepare.mockClear(); listCodingSessions(actor); const idleP = peopleQueries(prepare);
      for (const id of ids) updateSession(id, { state: "needs_you" });
      prepare.mockClear(); const waiting = listCodingSessions(actor);
      expect(waiting.filter((s) => s.waiting_reason).length).toBe(20);
      expect(peopleQueries(prepare)).toBe(idleP);
      // The review lookups of the bridge: the same statements as getSessionRow plus the old finder, nothing else.
      prepare.mockClear(); getSessionRow(actor.id, ids[0]!); transcript.listReviewParts(actor.id, ids[0]!); const baseline = prepare.mock.calls.length;
      prepare.mockClear(); expect(() => assertReviewWaiting(actor.id, ids[0]!, "creq-none0000")).toThrow(); expect(prepare.mock.calls.length).toBe(baseline);
      expect(peopleQueries(prepare)).toBe(0);
    } finally { prepare.mockRestore(); }
  });
  test("flag on: two finders in one tick compare once; a 20 row list compares each session once; a write between ticks is seen", async () => {
    const { actor, ids } = manyNeedsYou(20);
    for (const id of ids) for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, id)).all()) writeThroughCodingMessage(m.id);
    flag(true);
    await settled(); __resetPartsReadCountsForTests();
    const sl = spyOn(transcript, "listCodingMessages");
    try {
      readQuestionPartsFromParts(actor.id, ids[0]!, actor); readReviewPartsFromParts(actor.id, ids[0]!, actor); readQuestionPartsFromParts(actor.id, ids[0]!, actor);
      expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, reused: 2 });
      __resetPartsReadCountsForTests();
      const list = listCodingSessions(actor);
      expect(list.filter((s) => s.waiting_reason).length).toBe(20);
      expect(codingReadFromPartsCounts()).toMatchObject({ served: 20, notEqual: 0 });
      // A write in the same tick is seen at once (the write path bumps the generation) ...
      const m = db.select().from(codingMessages).where(eq(codingMessages.sessionId, ids[0]!)).all().at(-1)!;
      expect(readQuestionPartsFromParts(actor.id, ids[0]!, actor).every((r) => r.part.answered === undefined)).toBe(true);
      replaceCodingMessageParts(actor.id, m.id, [text("hi"), q("creq-cccc0000", "done")]);
      expect(readQuestionPartsFromParts(actor.id, ids[0]!, actor).map((r) => r.part.answered)).toEqual(["done"]);
      // ... and the next tick starts empty: the first call there compares again.
      await settled(); __resetPartsReadCountsForTests();
      readQuestionPartsFromParts(actor.id, ids[1]!, actor);
      expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, reused: 0 });
      await settled();
      readQuestionPartsFromParts(actor.id, ids[1]!, actor);
      expect(codingReadFromPartsCounts()).toMatchObject({ served: 2, reused: 0 });
    } finally { sl.mockRestore(); }
  });
});

describe("deletes that cascade to the copy are seen inside the same tick", () => {
  function warm() {
    const w = seeded();
    flag(true);
    __resetPartsReadCountsForTests();
    expect(readQuestionPartsFromParts(w.actor.id, w.session.id, w.actor).length).toBe(2);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, reused: 0 });
    const turnIds = db.select({ id: conversationTurns.id }).from(conversationTurns).all().map((t) => t.id);
    expect(db.select().from(conversationTurnParts).all().length).toBeGreaterThan(0);
    return { ...w, turnIds };
  }
  const refused = () => { const c = codingReadFromPartsCounts(); return c.gate + c.incomplete + c.notEqual; };
  test("a conversation tombstone", () => {
    const { actor, session } = warm();
    const chat = db.select().from(conversations).where(eq(conversations.codingSessionId, session.id)).get()!;
    tombstoneConversation(chat.id);
    expect(db.select().from(conversationTurnParts).all().length).toBe(0);
    readQuestionPartsFromParts(actor.id, session.id, actor);
    expect(codingReadFromPartsCounts().reused).toBe(0);
    expect(refused()).toBe(1);
  });
  test("the retention sweep", () => {
    const { actor, session } = warm();
    db.update(conversationTurns).set({ createdAt: "2000-01-01T00:00:00.000Z" }).run();
    runRetention();
    expect(db.select().from(conversationTurnParts).all().length).toBe(0);
    readQuestionPartsFromParts(actor.id, session.id, actor);
    expect(codingReadFromPartsCounts().reused).toBe(0);
    expect(refused()).toBe(1);
  });
  test("a person's erasure", () => {
    const { actor, session } = warm();
    erasePersonData(actor.id, []);
    expect(db.select().from(conversationTurnParts).all().length).toBe(0);
    readQuestionPartsFromParts(actor.id, session.id, actor);
    expect(codingReadFromPartsCounts().reused).toBe(0);
    expect(refused()).toBe(1);
  });
});

describe("the flag read adds no statement once settings are cached", () => {
  test("flag off: after one warm read, readFromPartsOn and a finder call prepare zero statements beyond the old finder's own", () => {
    const { actor, session } = seeded();
    readQuestionPartsFromParts(actor.id, session.id, actor);
    const prepare = spyOn(sqlite, "prepare");
    try {
      prepare.mockClear(); transcript.listQuestionParts(actor.id, session.id); const old = prepare.mock.calls.length;
      prepare.mockClear(); readQuestionPartsFromParts(actor.id, session.id, actor);
      expect(prepare.mock.calls.length).toBe(old);
      // A write of the flag is seen by the next call (the cache is invalidated by the settings write).
      flag(true); prepare.mockClear(); __resetPartsReadCountsForTests();
      readQuestionPartsFromParts(actor.id, session.id, actor);
      expect(codingReadFromPartsCounts().served).toBe(1);
    } finally { prepare.mockRestore(); }
  });
});
