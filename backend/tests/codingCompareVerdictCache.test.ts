// CODE-08 step 6c: a session whose last whole-session compare was EQUAL is not compared again while nothing changed (same transcript generation, same
// database data_version, same actor and role, flag still on). The gate runs on every call; only the verdict is remembered. A write in this process (the
// generation counter) or in another connection (data_version) drops it, and so does a flag write, a changed actor or role, and a fault.
import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db, dbPath, sqlite } from "@/db";
import { codingMessages, conversationTurnParts, conversations, people, sessions } from "@/db/schema";
import { tombstoneConversation } from "@/lib/conversationHistory";
import { conversationsRoutes } from "@/routes/conversations";
import { transcriptGeneration } from "@/lib/codingTranscriptGeneration";
import * as settings from "@/lib/settings";
import { createCodingSession, updateSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetPartsReadCountsForTests, __setPartsReadFaultForTests, codingCompareStats, codingReadFromPartsCounts, codingVerdictCountForTests, readCodingMessagesFromParts } from "@/lib/codingReadFromParts";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { runCodeTool } from "@/lib/coding/chatTool";
import type { PersonRow } from "@/types";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(true); settings.setHouseholdSettingValue("coding.read_from_parts", false); });
afterEach(() => { __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); setSystemTime(); });

const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes);
let signIns = 0;
function cookieFor(actor: PersonRow): string {
  const token = `token-${actor.id}-${++signIns}`;
  db.insert(sessions).values({ id: `auth-${actor.id}-${signIns}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }).run();
  return `session=${token}`;
}
const plainChat = (id: string, personId: string) => { const now = new Date().toISOString(); db.insert(conversations).values({ id, personId, surface: "chat", placement: "chat", mode: "chat", title: id, pinned: false, archived: false, status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run(); };
const text = (t: string): CodingPart => ({ type: "text", text: t });
const flag = (on: boolean) => settings.setHouseholdSettingValue("coding.read_from_parts", on);

function seeded() {
  const actor = owner();
  const session = createCodingSession(actor, input());
  updateSession(session.id, { state: "working" });
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("fix the bug")] });
  importCodingTranscript(actor, session.id);
  const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("Wor")] });
  replaceCodingMessageParts(actor.id, a.id, [text("Working on it.")]);
  importCodingTranscript(actor, session.id);
  for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, session.id)).all()) writeThroughCodingMessage(m.id);
  __resetPartsReadCountsForTests();
  return { actor, session, agentId: a.id };
}
/** SQL text of every statement prepared while fn runs. */
function sqlOf(fn: () => void): string[] {
  const seen: string[] = [];
  const real = sqlite.prepare.bind(sqlite) as (...a: unknown[]) => unknown;
  const prepare = spyOn(sqlite, "prepare").mockImplementation(((...args: unknown[]) => { seen.push(String(args[0])); return real(...args); }) as never);
  try { fn(); } finally { prepare.mockRestore(); }
  return seen;
}
const readsSourceParts = (sql: string[]) => sql.filter((s) => s.includes('"coding_messages"."parts"'));

describe("the remembered EQUAL verdict", () => {
  test("a second read with no write does zero whole-session compare work: no source-parts read, no compare, same bytes", () => {
    const { actor, session } = seeded();
    flag(true);
    const first = readCodingMessagesFromParts(session.id, actor);
    expect(codingCompareStats()).toEqual({ compares: 1, shortCircuits: 0 });
    let second: unknown;
    const sql = sqlOf(() => { second = readCodingMessagesFromParts(session.id, actor); });
    expect(second).toEqual(first);
    expect(codingCompareStats()).toEqual({ compares: 1, shortCircuits: 1 });
    expect(sql.length).toBeGreaterThan(0);
    expect(readsSourceParts(sql)).toEqual([]);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 2, notEqual: 0, incomplete: 0 });
  });
  test("the gate still runs on every call: a session that stops being the actor's own falls back at once", () => {
    const { actor, session } = seeded();
    flag(true);
    readCodingMessagesFromParts(session.id, actor);
    const sql = sqlOf(() => { readCodingMessagesFromParts(session.id, actor); });
    expect(sql.some((s) => s.includes('"coding_sessions"'))).toBe(true);
    const stranger = owner();
    readCodingMessagesFromParts(session.id, stranger);
    expect(codingReadFromPartsCounts().gate).toBe(1);
  });
  test("a write between polls forces a compare again (and a copy that missed the write is refused, never served)", () => {
    const { actor, session, agentId } = seeded();
    flag(true);
    readCodingMessagesFromParts(session.id, actor);
    replaceCodingMessageParts(actor.id, agentId, [text("Working on it, now done.")]);
    const after = readCodingMessagesFromParts(session.id, actor);
    expect(codingCompareStats().compares).toBe(2);
    expect(JSON.stringify(after)).toContain("now done");
    readCodingMessagesFromParts(session.id, actor);
    expect(codingCompareStats()).toEqual({ compares: 2, shortCircuits: 1 });
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("one more")] });
    const grown = readCodingMessagesFromParts(session.id, actor);
    expect(codingCompareStats().compares).toBe(3);
    expect(JSON.stringify(grown)).toContain("one more");
  });
  test("a write through ANOTHER connection (no bump possible) is caught by data_version: source edit and copy edit both force a compare and fall back", () => {
    const { actor, session, agentId } = seeded();
    flag(true);
    readCodingMessagesFromParts(session.id, actor);
    const other = new Database(dbPath);
    other.exec("PRAGMA busy_timeout = 5000");
    try {
      other.query("UPDATE coding_messages SET parts = ? WHERE id = ?").run(JSON.stringify([text("edited by a script")]), agentId);
      const seen = readCodingMessagesFromParts(session.id, actor);
      expect(codingCompareStats().compares).toBe(2);
      expect(codingReadFromPartsCounts().notEqual).toBe(1);
      expect(JSON.stringify(seen)).toContain("edited by a script");
      // Put the source back, then tamper with the copy instead.
      other.query("UPDATE coding_messages SET parts = ? WHERE id = ?").run(JSON.stringify([text("Working on it.")]), agentId);
      readCodingMessagesFromParts(session.id, actor);
      expect(codingCompareStats().compares).toBe(3);
      other.query("UPDATE conversation_turn_parts SET parts = ? WHERE message_id = ?").run(JSON.stringify([text("copy tampered")]), agentId);
      const tampered = readCodingMessagesFromParts(session.id, actor);
      expect(codingCompareStats().compares).toBe(4);
      expect(JSON.stringify(tampered)).not.toContain("copy tampered");
    } finally { other.close(); }
  });
  test("a flag write drops the verdict, on or off, and a fault drops it too", () => {
    const { actor, session } = seeded();
    flag(true);
    readCodingMessagesFromParts(session.id, actor);
    flag(false); flag(true); // no read in between
    readCodingMessagesFromParts(session.id, actor);
    expect(codingCompareStats()).toEqual({ compares: 2, shortCircuits: 0 });
    __setPartsReadFaultForTests(() => { throw new Error("boom"); });
    readCodingMessagesFromParts(session.id, actor);
    __setPartsReadFaultForTests(null);
    readCodingMessagesFromParts(session.id, actor);
    expect(codingCompareStats().compares).toBe(3);
  });
  test("another actor or a changed role never reuses a verdict", () => {
    const { actor, session } = seeded();
    flag(true);
    readCodingMessagesFromParts(session.id, actor);
    readCodingMessagesFromParts(session.id, { ...actor, role: "adult" } as PersonRow);
    expect(codingCompareStats().shortCircuits).toBe(0);
    expect(codingCompareStats().compares).toBe(2); // the other role compared for itself
    readCodingMessagesFromParts(session.id, actor);
    expect(codingCompareStats().shortCircuits).toBe(1); // each role has its own verdict
    const stranger = owner();
    readCodingMessagesFromParts(session.id, stranger);
    expect(codingReadFromPartsCounts().gate).toBe(1);
    expect(codingCompareStats().shortCircuits).toBe(1);
  });
  test("the cursor poll and the flag-off read neither consult nor populate the cache (no data_version statement, nothing remembered)", () => {
    const { actor, session } = seeded();
    const pragmas = () => { const q = spyOn(sqlite, "query"); return q; };
    const spy = pragmas();
    try {
      readCodingMessagesFromParts(session.id, actor); // flag off
      expect(spy.mock.calls.filter((c) => String(c[0]).includes("data_version"))).toEqual([]);
      expect(codingVerdictCountForTests()).toBe(0);
      flag(true);
      readCodingMessagesFromParts(session.id, actor, 1); // cursor poll
      expect(spy.mock.calls.filter((c) => String(c[0]).includes("data_version"))).toEqual([]);
      expect(codingVerdictCountForTests()).toBe(0);
    } finally { spy.mockRestore(); }
    expect(codingCompareStats()).toEqual({ compares: 0, shortCircuits: 0 });
    readCodingMessagesFromParts(session.id, actor);
    expect(codingVerdictCountForTests()).toBe(1);
  });
  test("a demotion between two reads of a cached EQUAL: the second read is refused by the gate, never served from the copy", () => {
    const { actor, session } = seeded();
    flag(true);
    const before = readCodingMessagesFromParts(session.id, actor);
    for (const role of ["teen", "child"] as const) {
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run();
      const demoted = db.select().from(people).where(eq(people.id, actor.id)).get() as PersonRow;
      const served = codingReadFromPartsCounts().served;
      const gate = codingReadFromPartsCounts().gate;
      expect(readCodingMessagesFromParts(session.id, demoted)).toEqual(before); // the old table answers, as before
      expect(codingReadFromPartsCounts()).toMatchObject({ served, gate: gate + 1 });
    }
    expect(codingCompareStats().shortCircuits).toBe(0);
  });
  test("a tombstoned conversation between two reads: the cached EQUAL is not served", () => {
    const { actor, session } = seeded();
    const chat = db.select().from(conversations).where(eq(conversations.codingSessionId, session.id)).get()!;
    flag(true);
    readCodingMessagesFromParts(session.id, actor);
    const served = codingReadFromPartsCounts().served;
    tombstoneConversation(chat.id);
    readCodingMessagesFromParts(session.id, actor);
    expect(codingReadFromPartsCounts().served).toBe(served);
    expect(codingCompareStats().shortCircuits).toBe(0);
  });
});

describe("re-linking a session to another chat never reuses a verdict", () => {
  const put = (actor: PersonRow, chat: string, cookie: string, sessionId: string | null) => app.request(`http://localhost/api/conversations/${chat}/workspace`, { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ session_id: sessionId }) });
  test("detach then attach to another chat (no read between): the next read compares again and serves the source's messages, never []", async () => {
    const { actor, session } = seeded();
    const chatA = db.select().from(conversations).where(eq(conversations.codingSessionId, session.id)).get()!;
    plainChat("chat-b", actor.id);
    const cookie = cookieFor(actor);
    flag(true);
    const before = readCodingMessagesFromParts(session.id, actor);
    expect(before.length).toBeGreaterThan(0);
    const gen = transcriptGeneration();
    expect((await put(actor, chatA.id, cookie, null)).status).toBe(200);
    expect((await put(actor, "chat-b", cookie, session.id)).status).toBe(200);
    expect(transcriptGeneration()).toBeGreaterThan(gen);
    const after = readCodingMessagesFromParts(session.id, actor);
    expect(after).toEqual(before);
    expect(codingCompareStats().compares).toBe(2);
    expect(codingReadFromPartsCounts().incomplete).toBe(1); // chat B has no copy rows: refused, the old table answered
  });
  test("even a re-link that bumps nothing (a writer not on the list) reads through another chat id, so the old verdict is not found", () => {
    const { actor, session } = seeded();
    const chatA = db.select().from(conversations).where(eq(conversations.codingSessionId, session.id)).get()!;
    plainChat("chat-d", actor.id);
    flag(true);
    const before = readCodingMessagesFromParts(session.id, actor);
    db.update(conversations).set({ codingSessionId: null }).where(eq(conversations.id, chatA.id)).run();
    db.update(conversations).set({ codingSessionId: session.id }).where(eq(conversations.id, "chat-d")).run();
    expect(readCodingMessagesFromParts(session.id, actor)).toEqual(before);
    expect(codingCompareStats().compares).toBe(2);
  });
  test("attach to another chat while the first still holds the session: still the source's messages", async () => {
    const { actor, session } = seeded();
    plainChat("chat-c", actor.id);
    const cookie = cookieFor(actor);
    flag(true);
    const before = readCodingMessagesFromParts(session.id, actor);
    expect((await put(actor, "chat-c", cookie, session.id)).status).toBe(200);
    expect(readCodingMessagesFromParts(session.id, actor)).toEqual(before);
  });
});

describe("a not-equal, too-large or incomplete verdict is remembered the same way", () => {
  test("a too-large session is not compared again on repeat calls, and the old table answers each time", () => {
    const { actor, session } = seeded();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "tool", tool: "command", status: "done", summary: "big", output: "x".repeat(4 * 1024 * 1024 + 10) }] });
    flag(true);
    const first = readCodingMessagesFromParts(session.id, actor);
    expect(codingCompareStats()).toEqual({ compares: 1, shortCircuits: 0 });
    let second: unknown;
    const sql = sqlOf(() => { second = readCodingMessagesFromParts(session.id, actor); });
    expect(second).toEqual(first);
    expect(codingCompareStats()).toEqual({ compares: 1, shortCircuits: 1 });
    expect(sql.filter((q) => q.includes('"conversation_turn_parts"'))).toEqual([]);
    expect(codingReadFromPartsCounts()).toMatchObject({ incomplete: 2, served: 0 });
  });
  test("a repair through another connection, or any write, makes the next call compare again and can go back to the copy", () => {
    const { actor, session, agentId } = seeded();
    flag(true);
    const good = db.select().from(conversationTurnParts).where(eq(conversationTurnParts.messageId, agentId)).get()!;
    const other = new Database(dbPath);
    other.exec("PRAGMA busy_timeout = 5000");
    try {
      other.query("UPDATE conversation_turn_parts SET parts = ? WHERE id = ?").run(JSON.stringify([text("broken copy")]), good.id);
      readCodingMessagesFromParts(session.id, actor);
      readCodingMessagesFromParts(session.id, actor);
      expect(codingCompareStats()).toEqual({ compares: 1, shortCircuits: 1 });
      expect(codingReadFromPartsCounts()).toMatchObject({ notEqual: 2, served: 0 });
      other.query("UPDATE conversation_turn_parts SET parts = ? WHERE id = ?").run(JSON.stringify(good.parts), good.id); // the backfill rerun
      readCodingMessagesFromParts(session.id, actor);
      expect(codingCompareStats().compares).toBe(2);
      expect(codingReadFromPartsCounts().served).toBe(1);
      other.query("UPDATE conversation_turn_parts SET parts = ? WHERE id = ?").run(JSON.stringify([text("broken again")]), good.id);
      readCodingMessagesFromParts(session.id, actor);
      expect(codingCompareStats().compares).toBe(3);
      replaceCodingMessageParts(actor.id, agentId, [text("rewritten")]); // an in-process write repairs the copy through the write-through
      readCodingMessagesFromParts(session.id, actor);
      expect(codingCompareStats().compares).toBe(4);
      expect(codingReadFromPartsCounts().served).toBe(2);
    } finally { other.close(); }
  });
  test("a read inside an open transaction remembers nothing", () => {
    const { actor, session } = seeded();
    flag(true);
    db.transaction(() => { readCodingMessagesFromParts(session.id, actor); readCodingMessagesFromParts(session.id, actor); });
    expect(codingCompareStats()).toEqual({ compares: 2, shortCircuits: 0 });
    readCodingMessagesFromParts(session.id, actor);
    readCodingMessagesFromParts(session.id, actor);
    expect(codingCompareStats()).toEqual({ compares: 3, shortCircuits: 1 });
  });
});

describe("the chat tool's `at` comes from the clock", () => {
  test("frozen clock: `at` is the frozen time for the read action, flag off and on, whatever the parts hold", async () => {
    const { actor, session, agentId } = seeded();
    const frozen = new Date("2026-12-24T10:11:12.000Z");
    const read = async () => { setSystemTime(frozen); try { return await runCodeTool({ actor, args: { action: "read", session_id: session.id }, callId: "c1", allowed: true, approved: false, tainted: false }); } finally { setSystemTime(); } };
    const off = await read();
    flag(true);
    const on = await read();
    replaceCodingMessageParts(actor.id, agentId, [text("a different reply with an at-looking 1999-01-01T00:00:00.000Z in it")]);
    const changed = await read();
    for (const o of [off, on, changed]) expect(o.at).toBe(frozen.toISOString());
  });
});
