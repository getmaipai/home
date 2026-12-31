// CODE-08 step 6d: the session list reads its transcript facts (question, review, failure line, review count) for every session. With the flag on each session used
// to pay its own gate queries and copy read, so the cost grew with the number of sessions. The list now resolves the actor once, loads chats, messages and copy rows
// in batches, and feeds the SAME gate predicate and the SAME compare. These tests pin: (1) the statement count does not grow with the number of sessions, flag off,
// flag on cold and flag on warm; (2) the list answer is byte for byte what the per-session path (getCodingSession) answers for every session, over a mix of the hostile
// cases; (3) the counters by reason are the same either way.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Database } from "bun:sqlite";
import { db, dbPath, sqlite } from "@/db";
import { codingMessages, conversations, people } from "@/db/schema";
import { createCodingSession, getCodingSession, listCodingSessions, updateSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, listCodingMessages, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetPartsReadCountsForTests, codingReadFromPartsCounts, listReadContext, type PartsReadCounts } from "@/lib/codingReadFromParts";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { setHouseholdSettingValue } from "@/lib/settings";
import { newConversationId } from "@/lib/id";
import { input, owner, person, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(true); setHouseholdSettingValue("coding.read_from_parts", false); });
afterEach(() => { __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
const flag = (on: boolean) => setHouseholdSettingValue("coding.read_from_parts", on);

type Kind = "needs_you" | "failed" | "idle" | "working" | "done";
const KINDS: Kind[] = ["needs_you", "failed", "idle", "working", "done"];

/** One session of the given kind with a workspace chat and a copied transcript (the copy equals the source). */
function seedSession(actor: PersonRow, kind: Kind, n: number): string {
  const session = createCodingSession(actor, input({ title: `Session ${n}` }));
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text(`fix bug ${n}`)] });
  importCodingTranscript(actor, session.id);
  if (kind === "needs_you") appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "question", request_id: `q${n}`, question: `Which file for ${n}?`, options: ["a.ts", "b.ts"] }] });
  else if (kind === "failed" || kind === "idle") appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("Trying"), { type: "stopped", reason: "error", code: "engine_down" }] });
  else appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("Done."), { type: "review", request_id: `r${n}`, summary: "look at this" }] });
  if (kind === "done") appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "review", request_id: `r2-${n}`, summary: "second look", done: true }] });
  for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, session.id)).all()) writeThroughCodingMessage(m.id);
  updateSession(session.id, { state: kind, lastActivityAt: new Date(Date.now() + n * 1000).toISOString() });
  return session.id;
}
function seedMany(actor: PersonRow, count: number): string[] { return Array.from({ length: count }, (_, i) => seedSession(actor, KINDS[i % KINDS.length]!, i)); }

/** Number of SQL statements prepared or queried while fn runs. */
function statementsOf(fn: () => void): number {
  let n = 0;
  const realPrepare = sqlite.prepare.bind(sqlite) as (...a: unknown[]) => unknown;
  const realQuery = sqlite.query.bind(sqlite) as (...a: unknown[]) => unknown;
  const prepare = spyOn(sqlite, "prepare").mockImplementation(((...args: unknown[]) => { n++; return realPrepare(...args); }) as never);
  const query = spyOn(sqlite, "query").mockImplementation(((...args: unknown[]) => { n++; return realQuery(...args); }) as never);
  try { fn(); } finally { prepare.mockRestore(); query.mockRestore(); }
  return n;
}

describe("statements per list call", () => {
  const measure = (mode: "off" | "on cold" | "on warm", size: number): number => {
    rig.restore(); rig = startRig(); __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(true);
    const actor = owner();
    seedMany(actor, size);
    flag(mode !== "off");
    __resetPartsReadCountsForTests();
    if (mode === "on warm") listCodingSessions(actor); // the verdict cache now holds every session
    if (mode !== "on warm") __resetPartsReadCountsForTests();
    const n = statementsOf(() => { listCodingSessions(actor); });
    if (mode === "on cold") expect(codingReadFromPartsCounts().served + codingReadFromPartsCounts().notEqual + codingReadFromPartsCounts().incomplete).toBeGreaterThan(0);
    return n;
  };
  for (const mode of ["on cold", "on warm"] as const) {
    test(`flag ${mode}: 3 sessions and 30 sessions run the same number of statements`, () => {
      expect(measure(mode, 3)).toBe(measure(mode, 30));
    });
  }
  test("flag off is the OLD per-session list, unchanged: the pre-change counts (11 for 3 sessions, 53 for 30: one grouped statement each for the helpers' totals, the pull requests and the open checks cards), so no batch loader runs", () => {
    expect([measure("off", 3), measure("off", 30)]).toEqual([11, 53]);
  });
});

const asJson = (rows: unknown) => JSON.stringify(rows);
const countsOf = (): PartsReadCounts => ({ ...codingReadFromPartsCounts() });

/** Every session of the actor through the per-session path (the reference), in the list's order. */
function perSession(actor: PersonRow, ids: string[]): unknown[] { return ids.map((id) => getCodingSession(actor, id)); }
function listOrder(actor: PersonRow): string[] { return listCodingSessions(actor).map((s) => s.id); }

describe("the batched list answers exactly what the per-session path answers", () => {
  test("a clean mix, flag off and flag on (cold and warm): same bytes and same counters by reason", () => {
    const actor = owner();
    seedMany(actor, 12);
    for (const on of [false, true]) {
      flag(on);
      __resetPartsReadCountsForTests();
      const ids = listOrder(actor);
      __resetPartsReadCountsForTests();
      const reference = perSession(actor, ids);
      const referenceCounts = countsOf();
      __resetPartsReadCountsForTests();
      const batched = listCodingSessions(actor);
      expect(asJson(batched)).toBe(asJson(reference));
      expect(countsOf()).toEqual(referenceCounts);
      const warm = listCodingSessions(actor); // warm verdict cache
      expect(asJson(warm)).toBe(asJson(reference));
    }
  });

  test("hostile mix: a trashed chat, no workspace chat, a chat owned by another person, a too-large session, a stale copy, a demoted owner", () => {
    const actor = owner();
    const ids = seedMany(actor, 15); // kinds cycle needs_you, failed, idle, working, done
    const chatOf = (sid: string) => db.select().from(conversations).where(eq(conversations.codingSessionId, sid)).get()!;
    // trashed chat (needs_you session 0)
    db.update(conversations).set({ status: "deleted" }).where(eq(conversations.id, chatOf(ids[0]!).id)).run();
    // no workspace chat (failed session 1)
    db.update(conversations).set({ codingSessionId: null }).where(eq(conversations.id, chatOf(ids[1]!).id)).run();
    // the chat belongs to someone else (idle session 2)
    const other = person("adult");
    db.update(conversations).set({ personId: other.id }).where(eq(conversations.id, chatOf(ids[2]!).id)).run();
    // a stale copy: the source moved on, the copy did not (needs_you session 5)
    appendCodingMessage({ sessionId: ids[5]!, personId: actor.id, role: "agent", parts: [{ type: "question", request_id: "late", question: "Newest question?", options: ["x"] }] });
    // a too-large session: the copy never took the message (failed session 6)
    appendCodingMessage({ sessionId: ids[6]!, personId: actor.id, role: "agent", parts: [...Array.from({ length: 25 }, () => text("x".repeat(190_000))), { type: "stopped", reason: "error", code: "huge" }] });
    for (const sid of [ids[5]!, ids[6]!]) for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, sid)).all()) { try { writeThroughCodingMessage(m.id); } catch { /* counted by the writer */ } }
    // make session 5's copy stale after all: change the source behind the write-through
    const first = db.select().from(codingMessages).where(eq(codingMessages.sessionId, ids[5]!)).all()[0]!;
    db.update(codingMessages).set({ parts: [text("changed behind the copy")] as never }).where(eq(codingMessages.id, first.id)).run();

    for (const on of [false, true]) {
      flag(on);
      __resetPartsReadCountsForTests();
      const order = listOrder(actor);
      __resetPartsReadCountsForTests();
      const reference = perSession(actor, order);
      const referenceCounts = countsOf();
      __resetPartsReadCountsForTests();
      expect(asJson(listCodingSessions(actor))).toBe(asJson(reference));
      expect(countsOf()).toEqual(referenceCounts);
      if (on) expect(referenceCounts.served > 0 && referenceCounts.gate > 0 && referenceCounts.notEqual > 0 && referenceCounts.incomplete > 0).toBe(true); // the mix reaches every reason
    }

    // a demoted owner: the gate refuses, the old table answers, the list is still the per-session answer
    flag(true);
    for (const role of ["teen", "child"] as const) {
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run();
      __resetPartsReadCountsForTests();
      const order = listOrder(actor);
      __resetPartsReadCountsForTests();
      const reference = perSession(actor, order);
      const referenceCounts = countsOf();
      __resetPartsReadCountsForTests();
      expect(asJson(listCodingSessions(actor))).toBe(asJson(reference));
      expect(countsOf()).toEqual(referenceCounts);
      expect(referenceCounts.gate).toBeGreaterThan(0);
    }
  });

  test("an admin listing: another person's session is never in the list, and the list of an admin with sessions of their own matches the per-session path", () => {
    const admin = person("owner");
    const adult = person("adult");
    seedMany(adult, 4);
    const own = seedMany(admin, 5);
    flag(true);
    __resetPartsReadCountsForTests();
    const list = listCodingSessions(admin);
    expect(list.map((s) => s.person_id)).toEqual(list.map(() => admin.id));
    expect(list.length).toBe(own.length);
    __resetPartsReadCountsForTests();
    expect(asJson(list)).toBe(asJson(perSession(admin, list.map((s) => s.id))));
  });
});

describe("more sessions than one batch", () => {
  test("130 sessions (two chunks): the list equals the per-session path, flag on, and the statements stay a small constant per chunk", () => {
    const actor = owner();
    seedMany(actor, 130);
    flag(true);
    __resetPartsReadCountsForTests();
    const list = listCodingSessions(actor);
    __resetPartsReadCountsForTests();
    expect(asJson(list)).toBe(asJson(perSession(actor, list.map((s) => s.id))));
    __resetPartsReadCountsForTests();
    expect(statementsOf(() => { listCodingSessions(actor); })).toBeLessThan(30);
  });
});

describe("tie-break, chunk boundaries, empty list, duplicate ids, data_version order", () => {
  test("two workspace chats on the same session: both paths choose the same one (the lowest rowid), flag on", () => {
    const actor = owner();
    const ids = seedMany(actor, 5);
    const sid = ids[0]!; // needs_you
    const first = db.select().from(conversations).where(eq(conversations.codingSessionId, sid)).get()!;
    const now = new Date().toISOString();
    db.insert(conversations).values({ id: newConversationId(), personId: actor.id, surface: "chat", placement: "chat", mode: "chat", title: "second", pinned: false, archived: false, status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now, codingSessionId: sid } as never).run();
    flag(true);
    __resetPartsReadCountsForTests();
    const order = listOrder(actor);
    __resetPartsReadCountsForTests();
    const reference = perSession(actor, order);
    const referenceCounts = countsOf();
    __resetPartsReadCountsForTests();
    expect(asJson(listCodingSessions(actor))).toBe(asJson(reference));
    expect(countsOf()).toEqual(referenceCounts);
    expect(referenceCounts.served).toBeGreaterThan(0);
    expect(referenceCounts.incomplete + referenceCounts.notEqual).toBe(0); // the real chat (first rowid) was chosen by both, never the empty second one
    expect(db.select().from(conversations).where(eq(conversations.codingSessionId, sid)).all()[0]!.id).toBe(first.id);
  });

  for (const size of [99, 100, 101]) {
    test(`${size} sessions: the list equals the per-session path and statements are flat inside a chunk`, () => {
      const actor = owner();
      seedMany(actor, size);
      flag(true);
      __resetPartsReadCountsForTests();
      const list = listCodingSessions(actor);
      expect(list.length).toBe(size);
      __resetPartsReadCountsForTests();
      expect(asJson(list)).toBe(asJson(perSession(actor, list.map((s) => s.id))));
    });
  }
  test("101 sessions need a second chunk (more statements than 100), 99 and 100 the same", () => {
    const run = (size: number) => { rig.restore(); rig = startRig(); __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(true); const actor = owner(); seedMany(actor, size); flag(true); __resetPartsReadCountsForTests(); return statementsOf(() => { listCodingSessions(actor); }); };
    const [a, b, c] = [run(99), run(100), run(101)];
    expect(a).toBe(b);
    expect(c).toBeGreaterThan(b);
  });

  test("an empty list is empty, flag off and on, and runs no message or copy statement", () => {
    const actor = owner();
    for (const on of [false, true]) { flag(on); expect(listCodingSessions(actor)).toEqual([]); }
    expect(statementsOf(() => { listCodingSessions(actor); })).toBeLessThan(3);
  });

  test("duplicate ids in the context do not break it: same messages, chat and copy as the single reads", () => {
    const actor = owner();
    const ids = seedMany(actor, 3);
    flag(true);
    const ctx = listReadContext(actor.id, [ids[0]!, ids[0]!, ids[1]!], [ids[0]!, ids[0]!], () => actor);
    expect(asJson(ctx.wire(ids[0]!))).toBe(asJson(listCodingMessages(actor.id, ids[0]!)));
    expect(ctx.chat(ids[0]!)?.id).toBe(db.select().from(conversations).where(eq(conversations.codingSessionId, ids[0]!)).get()!.id);
    expect(ctx.copy(ids[0]!, ctx.chat(ids[0]!)!.id).length).toBe(db.select().from(codingMessages).where(eq(codingMessages.sessionId, ids[0]!)).all().length);
  });

  test("data_version is read before a chunk's rows: constant inside a chunk, newer after another connection writes before the next chunk", () => {
    const actor = owner();
    const ids = seedMany(actor, 101);
    const ctx = listReadContext(actor.id, ids, ids, () => actor);
    const first = ctx.dataVersion(ids[0]!);
    const other = new Database(dbPath);
    try { other.exec("UPDATE people SET updated_at = '2030-01-01T00:00:00.000Z' WHERE id = '" + actor.id + "'"); } finally { other.close(); }
    expect(ctx.dataVersion(ids[1]!)).toBe(first); // same chunk, same reading
    expect(ctx.dataVersion(ids[100]!)).not.toBe(first); // next chunk reads after the write
  });
});
