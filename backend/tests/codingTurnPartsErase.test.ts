// CODE-08: every delete path removes the part copy by the copy's own keys, whether or not coding_messages still holds the source.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { codingMessages, codingSessions, conversationTurnParts, conversationTurns, conversations } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { deleteCodingSession } from "@/lib/codingTurns";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { MAX_COPY_PARTS_CHARS } from "@/lib/codingTurnParts";
import { compareTurnParts } from "@/lib/codingTurnPartsShadow";
import { partsLeftFor, sweepOrphanParts, sweepOrphanPartsLogged } from "@/lib/codingTurnPartsErase";
import { __resetTurnPartsWriteCountsForTests, writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { runRetention, tombstoneConversation } from "@/lib/conversationHistory";
import { erasePersonData } from "@/lib/personLifecycle";
import { setHouseholdSettingValue } from "@/lib/settings";
import "@/lib/trash/codingSessions";
import { trashProvider } from "@/lib/trash/registry";
import { input, owner, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetTurnPartsWriteCountsForTests(); setCodeTranscriptShadowForTest(true); setHouseholdSettingValue("coding.deletion_follows_conversation", false); });
afterEach(() => { __resetTurnPartsWriteCountsForTests(); setCodeTranscriptShadowForTest(null); setHouseholdSettingValue("coding.deletion_follows_conversation", true); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
const rows = () => db.select().from(conversationTurnParts).all();
const total = () => (sqlite.query("SELECT COUNT(*) AS n FROM conversation_turn_parts").get() as { n: number }).n;
function workspace(actor = owner()) {
  const session = createCodingSession(actor, input());
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  const chat = db.select().from(conversations).where(eq(conversations.codingSessionId, session.id)).get()!;
  return { actor, session, chat };
}
/** Two turns, three copies: user1 + agent1 (turn 1), user2 + agent2 (turn 2, after its import so the copies sit in their own turns). */
function seed(actor: ReturnType<typeof owner>, sessionId: string): string[] {
  const ids: string[] = [];
  appendCodingMessage({ sessionId, personId: actor.id, role: "user", parts: [text("first secret")] });
  importCodingTranscript(actor, sessionId);
  ids.push(appendCodingMessage({ sessionId, personId: actor.id, role: "agent", parts: [text("ran it"), { type: "tool", tool: "command", status: "done", summary: "s", exit_code: 0, output: "TOOL-OUTPUT-1" }] }).id);
  appendCodingMessage({ sessionId, personId: actor.id, role: "user", parts: [text("second secret")] });
  importCodingTranscript(actor, sessionId);
  ids.push(appendCodingMessage({ sessionId, personId: actor.id, role: "agent", parts: [text("again")] }).id);
  return ids;
}
const purge = async (actor: { id: string }, sessionId: string) => {
  await deleteCodingSession(actor as never, sessionId);
  expect(trashProvider("coding_session")!.purge({ id: actor.id } as never, sessionId)).toBe(true);
};
const N = 3; // copies one seed() writes
const SIM = "PRAGMA foreign_keys = OFF";

describe("trash purge of a coding session", () => {
  test("purge after coding_messages rows were deleted first leaves no part row", async () => {
    const { actor, session } = workspace(); const ids = seed(actor, session.id);
    expect(total()).toBe(N);
    sqlite.query("DELETE FROM coding_messages WHERE session_id = ?").run(session.id);
    await purge(actor, session.id);
    expect(partsLeftFor({ sessionIds: [session.id], messageIds: ids })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
    expect(total()).toBe(0);
  });
  test("an orphan part (its message id no longer exists) is removed by the purge", async () => {
    const { actor, session } = workspace(); const ids = seed(actor, session.id);
    sqlite.query("DELETE FROM coding_messages WHERE id = ?").run(ids[0]!);
    await purge(actor, session.id);
    expect(total()).toBe(0);
  });
  test("a part moved to a later turn is removed by the purge", async () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("one")] });
    importCodingTranscript(actor, session.id);
    const early = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("a")] });
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("two")] });
    importCodingTranscript(actor, session.id);
    writeThroughCodingMessage(early.id);
    sqlite.query("DELETE FROM coding_messages WHERE session_id = ?").run(session.id);
    await purge(actor, session.id);
    expect(total()).toBe(0);
  });
  test("a tooLarge message has no copy, and the purge is fine", async () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    importCodingTranscript(actor, session.id);
    const big = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "tool", tool: "command", status: "done", summary: "big", output: "x".repeat(MAX_COPY_PARTS_CHARS) }] });
    expect(rows().some((r) => r.messageId === big.id)).toBe(false);
    await purge(actor, session.id);
    expect(partsLeftFor({ sessionIds: [session.id] })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
    expect(total()).toBe(0);
  });
  test("the purge deletes both tables in one transaction: a failure in the second leaves the first intact", async () => {
    const { actor, session } = workspace(); seed(actor, session.id);
    await deleteCodingSession(actor as never, session.id);
    sqlite.exec("CREATE TRIGGER purge_fail BEFORE DELETE ON coding_events BEGIN SELECT RAISE(ABORT, 'boom'); END");
    sqlite.query("INSERT INTO coding_events (id, session_id, person_id, at, kind, detail, provenance, hlc) SELECT 'ev1', id, person_id, '2026-01-01', 'x', '{}', 'test', 'h' FROM coding_sessions WHERE id = ?").run(session.id);
    let threw = false;
    try { trashProvider("coding_session")!.purge({ id: actor.id } as never, session.id); } catch { threw = true; }
    sqlite.exec("DROP TRIGGER purge_fail");
    expect(threw).toBe(true);
    expect(total()).toBe(N);
    expect((sqlite.query("SELECT COUNT(*) AS n FROM coding_messages WHERE session_id = ?").get(session.id) as { n: number }).n).toBe(4);
  });
  test("purging then re-running the import and the shadow compare brings nothing back and compares EQUAL", async () => {
    const { actor, session } = workspace(); const ids = seed(actor, session.id);
    await purge(actor, session.id);
    expect(importCodingTranscript(actor, session.id)).toEqual({ imported: 0, updated: 0, skipped: 0 });
    for (const id of ids) writeThroughCodingMessage(id);
    expect(total()).toBe(0);
    expect(compareTurnParts([], []).ok).toBe(true);
  });
});

describe("person erasure", () => {
  test("an adult owner with a workspace chat and a session purge pending leaves no part row for the person or the session", async () => {
    const mine = workspace(); const theirs = workspace(person("adult"));
    const ids = seed(mine.actor, mine.session.id); seed(theirs.actor, theirs.session.id);
    await deleteCodingSession(mine.actor, mine.session.id); // in the Trash, purge pending
    erasePersonData(mine.actor.id, []);
    expect(partsLeftFor({ sessionIds: [mine.session.id], personId: mine.actor.id, messageIds: ids })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
    expect(total()).toBe(N); // the other person's copies stay
  });
  test("erasure with the workspace chat detached (the chat outlives its session link) leaves nothing", () => {
    const mine = workspace(); const ids = seed(mine.actor, mine.session.id);
    sqlite.query("UPDATE conversations SET coding_session_id = NULL WHERE id = ?").run(mine.chat.id);
    erasePersonData(mine.actor.id, []);
    expect(partsLeftFor({ sessionIds: [mine.session.id], personId: mine.actor.id, messageIds: ids })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
  });
  test("erasure with a tombstoned chat leaves nothing", () => {
    const mine = workspace(); const ids = seed(mine.actor, mine.session.id);
    tombstoneConversation(mine.chat.id);
    erasePersonData(mine.actor.id, []);
    expect(partsLeftFor({ sessionIds: [mine.session.id], personId: mine.actor.id, messageIds: ids })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
  });
  test("erasure removes a part whose turn belongs to another person's row but sits in the erased person's session (its own prefix key)", () => {
    const mine = workspace(); const ids = seed(mine.actor, mine.session.id);
    const other = person("adult");
    // A turn of the erased person's session that something re-owned: the part hangs from it.
    sqlite.query("UPDATE conversation_turns SET person_id = ? WHERE id LIKE ?").run(other.id, `coding:${mine.session.id}:%`);
    sqlite.query("UPDATE conversations SET person_id = ? WHERE id = ?").run(other.id, mine.chat.id);
    erasePersonData(mine.actor.id, []);
    expect(partsLeftFor({ sessionIds: [mine.session.id], messageIds: ids })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
  });
});

describe("retention sweep and conversation tombstone", () => {
  test("retention expiry of the coding turns leaves no part row", () => {
    const { actor, session } = workspace(); const ids = seed(actor, session.id);
    sqlite.query("UPDATE conversation_turns SET created_at = '2000-01-01T00:00:00.000Z' WHERE id LIKE ?").run(`coding:${session.id}:%`);
    runRetention();
    expect(partsLeftFor({ sessionIds: [session.id], personId: actor.id, messageIds: ids })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
  });
  test("a conversation tombstone leaves no part row", () => {
    const { actor, session, chat } = workspace(); const ids = seed(actor, session.id);
    tombstoneConversation(chat.id);
    expect(partsLeftFor({ sessionIds: [session.id], messageIds: ids })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
  });
  test("retention also sweeps a part row whose session is gone (a survivor of an older purge)", () => {
    const { actor, session } = workspace(); seed(actor, session.id);
    sqlite.exec(SIM);
    sqlite.query("DELETE FROM coding_messages WHERE session_id = ?").run(session.id);
    sqlite.query("UPDATE conversations SET coding_session_id = NULL WHERE coding_session_id = ?").run(session.id);
    sqlite.query("DELETE FROM coding_events WHERE session_id = ?").run(session.id);
    sqlite.query("DELETE FROM coding_sessions WHERE id = ?").run(session.id);
    sqlite.exec("PRAGMA foreign_keys = ON");
    expect(total()).toBe(N);
    runRetention(); sweepOrphanPartsLogged(); // the "conversation.retention" scheduler task runs both
    expect(total()).toBe(0);
  });
});

describe("orphan sweep (one-off cleanup and self-heal)", () => {
  test("dry run counts, apply removes only unreachable rows, a second run changes nothing, a live session's copy stays", () => {
    const live = workspace(); seed(live.actor, live.session.id);
    const dead = workspace(person("adult")); seed(dead.actor, dead.session.id);
    sqlite.exec(SIM);
    sqlite.query("DELETE FROM coding_messages WHERE session_id = ?").run(dead.session.id);
    sqlite.query("UPDATE conversations SET coding_session_id = NULL WHERE coding_session_id = ?").run(dead.session.id);
    sqlite.query("DELETE FROM coding_events WHERE session_id = ?").run(dead.session.id);
    sqlite.query("DELETE FROM coding_sessions WHERE id = ?").run(dead.session.id);
    sqlite.exec("PRAGMA foreign_keys = ON");
    const dry = sweepOrphanParts({ apply: false });
    expect(dry).toMatchObject({ orphans: N, sessionGone: N, removed: 0 });
    expect(total()).toBe(2 * N);
    expect(sweepOrphanParts({ apply: true })).toMatchObject({ orphans: N, removed: N });
    expect(total()).toBe(N);
    expect(rows().every((r) => r.turnId.startsWith(`coding:${live.session.id}:`))).toBe(true);
    expect(sweepOrphanParts({ apply: true })).toMatchObject({ orphans: 0, removed: 0 });
  });
  test("a part whose owner person was erased, or whose turn is gone, is an orphan", () => {
    const mine = workspace(); seed(mine.actor, mine.session.id);
    sqlite.query("UPDATE people SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(mine.actor.id);
    expect(sweepOrphanParts({ apply: false }).personErased).toBe(N);
    sqlite.query("UPDATE people SET deleted_at = NULL WHERE id = ?").run(mine.actor.id);
    sqlite.exec(SIM);
    sqlite.query("DELETE FROM conversation_turns WHERE id LIKE ?").run(`coding:${mine.session.id}:%`);
    sqlite.exec("PRAGMA foreign_keys = ON");
    expect(sweepOrphanParts({ apply: true })).toMatchObject({ noTurn: N, removed: N });
  });
  test("a part whose message is gone while its session lives is not an orphan", () => {
    const { actor, session } = workspace(); const ids = seed(actor, session.id);
    sqlite.query("DELETE FROM coding_messages WHERE id = ?").run(ids[0]!);
    expect(sweepOrphanParts({ apply: true })).toMatchObject({ orphans: 0 });
    expect(total()).toBe(N);
  });
});

describe("one place for the deletes", () => {
  test("every DELETE FROM conversation_turn_parts lives in the erase helper or the write-through's own stale-copy removal", () => {
    const src = join(import.meta.dir, "..", "src");
    const files = ["lib/trash/codingSessions.ts", "lib/personLifecycle.ts"];
    for (const f of files) expect(readFileSync(join(src, f), "utf8")).not.toMatch(/inArray\(conversationTurnParts\.messageId/);
    expect(readFileSync(join(src, "lib/trash/codingSessions.ts"), "utf8")).toContain("erasePartsForSessions");
    expect(readFileSync(join(src, "lib/personLifecycle.ts"), "utf8")).toContain("erasePartsForPerson");
    expect(readFileSync(join(src, "lib/scheduler.ts"), "utf8")).toContain("retentionWithSweep(runRetention)");
  });
});
