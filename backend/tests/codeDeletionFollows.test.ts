// Rule 12 step 10: a chat and the coding workspace it holds are deleted, restored and purged together (household setting coding.deletion_follows_conversation).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { apiKeys, codingEvents, codingMessages, codingQueuedMessages, codingSessions, conversations, conversationTurns } from "@/db/schema";
import { createSessionKey } from "@/lib/apiKeys";
import { createCodingSession, getSessionRow } from "@/lib/codingSessions";
import { deleteCodingSession, setCodingRuntime, submitTurn, turnFinished, turnState } from "@/lib/codingTurns";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { deleteConversationById, getConversation, listConversations } from "@/lib/conversationHistory";
import { erasePersonData } from "@/lib/personLifecycle";
import { setHouseholdSettingValue } from "@/lib/settings";
import "@/lib/trash/codingSessions";
import { purgeExpired, trashProvider } from "@/lib/trash/registry";
import { nextHlc } from "@/lib/hlc";
import { fakeAgent } from "./codingFakes";
import { input, owner, person, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); });
afterEach(() => { setHouseholdSettingValue("coding.deletion_follows_conversation", true); rig.restore(); });

function workspace(actor = owner()) {
  const session = createCodingSession(actor, input());
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  const chat = db.select().from(conversations).where(eq(conversations.codingSessionId, session.id)).get()!;
  return { actor, session, chat };
}
const sessionRow = (id: string) => db.select().from(codingSessions).where(eq(codingSessions.id, id)).get();
const addTurn = (chatId: string, personId: string) => db.insert(conversationTurns).values({ id: `turn-${chatId}`, conversationId: chatId, personId, surface: "chat", userText: "hi", replyText: "ok", source: "hub", safetyAction: "allow", createdAt: new Date().toISOString(), hlc: nextHlc() } as never).run();
const restore = (personId: string, id: string) => trashProvider("coding_session")!.restore({ id: personId } as never, id);
const purgeNow = (personId: string, id: string) => trashProvider("coding_session")!.purge({ id: personId } as never, id);

describe("deleting a chat takes its workspace to the trash", () => {
  test("the session is in the 30 day trash, the chat is gone, and restoring the session gives a fresh chat", async () => {
    const { actor, session, chat } = workspace();
    expect(deleteConversationById(actor, chat.id).ok).toBe(true);
    const row = sessionRow(session.id)!;
    expect(row.deletedAt).not.toBeNull(); expect(row.trashUntil).not.toBeNull(); expect(row.state).toBe("archived");
    expect(Date.parse(row.trashUntil!) - Date.parse(row.deletedAt!)).toBeGreaterThan(29 * 86_400_000);
    expect(db.select().from(conversations).where(eq(conversations.id, chat.id)).get()).toMatchObject({ status: "deleted", codingSessionId: null });
    expect(restore(actor.id, session.id)).toBe(true);
    expect(sessionRow(session.id)!.deletedAt).toBeNull();
    expect(ensureWorkspaceConversation(actor, session.id)).toBe(true); // the workspace has its chat again
  });
  test("the sandbox is destroyed and a running turn is stopped first", async () => {
    const agent = fakeAgent(); setCodingRuntime({ agent: agent.agent, sandbox: rig.sandbox.sandbox });
    const { actor, session, chat } = workspace();
    const t = submitTurn(actor, session.id, "go"); await settled(); expect(turnState(t.turn_id)).toBe("running");
    const key = createSessionKey(actor, session.id, 3_600_000);
    deleteConversationById(actor, chat.id); await settled();
    expect(turnState(t.turn_id)).not.toBe("running"); await turnFinished(t.turn_id);
    expect(rig.sandbox.events).toContain(`destroy:${session.id}`);
    expect(db.select().from(apiKeys).where(eq(apiKeys.sessionId, session.id)).all().every((k) => k.revokedAt !== null)).toBe(true); expect(key).toMatch(/^maipai_key_/);
  });
  test("deleting twice is harmless", () => {
    const { actor, session, chat } = workspace();
    expect(deleteConversationById(actor, chat.id).ok).toBe(true);
    const first = sessionRow(session.id)!.deletedAt;
    expect(deleteConversationById(actor, chat.id).ok).toBe(false);
    expect(sessionRow(session.id)!.deletedAt).toBe(first);
  });
  test("another person's workspace is untouched", () => {
    const mine = workspace(); const theirs = workspace(person("adult"));
    deleteConversationById(mine.actor, mine.chat.id);
    expect(sessionRow(theirs.session.id)!.deletedAt).toBeNull();
    expect(db.select().from(conversations).where(eq(conversations.id, theirs.chat.id)).get()!.status).not.toBe("deleted");
  });
  test("with the setting off the session stays and keeps its link as before", () => {
    setHouseholdSettingValue("coding.deletion_follows_conversation", false);
    const { actor, session, chat } = workspace();
    deleteConversationById(actor, chat.id);
    expect(sessionRow(session.id)!.deletedAt).toBeNull();
    expect(db.select().from(conversations).where(eq(conversations.id, chat.id)).get()).toMatchObject({ status: "deleted", codingSessionId: session.id });
  });
});

describe("deleting a workspace hides its chat", () => {
  test("the chat leaves the list and the lookup, and returns with the restored session", async () => {
    const { actor, session, chat } = workspace();
    expect(listConversations(actor).map((c) => c.id)).toContain(chat.id);
    expect(await deleteCodingSession(actor, session.id)).toBe(true);
    expect(listConversations(actor, undefined, undefined, { archived: "include" }).map((c) => c.id)).not.toContain(chat.id);
    expect(getConversation(actor, chat.id).ok).toBe(false);
    expect(await deleteCodingSession(actor, session.id)).toBe(false); // already in the trash
    expect(restore(actor.id, session.id)).toBe(true);
    expect(listConversations(actor).map((c) => c.id)).toContain(chat.id);
    expect(getConversation(actor, chat.id).ok).toBe(true);
  });
  test("with the setting off the chat stays visible as before", async () => {
    setHouseholdSettingValue("coding.deletion_follows_conversation", false);
    const { actor, session, chat } = workspace();
    await deleteCodingSession(actor, session.id);
    expect(getConversation(actor, chat.id).ok).toBe(true);
  });
});

describe("the final purge", () => {
  test("destroys the sandbox first, then removes the chat's turns, the messages and the record", async () => {
    const { actor, session, chat } = workspace(); addTurn(chat.id, actor.id);
    sqlite.query("INSERT INTO coding_messages (id, session_id, person_id, seq, role, parts, created_at, hlc) VALUES ('cmsg-p1', ?, ?, 1, 'user', '[]', ?, ?)").run(session.id, actor.id, new Date().toISOString(), nextHlc());
    await deleteCodingSession(actor, session.id); rig.sandbox.events.length = 0;
    expect(purgeNow(actor.id, session.id)).toBe(true);
    expect(rig.sandbox.events).toEqual([`destroy:${session.id}`]);
    expect(sessionRow(session.id)).toBeUndefined();
    expect(db.select().from(codingMessages).where(eq(codingMessages.sessionId, session.id)).all()).toEqual([]);
    expect(db.select().from(conversationTurns).where(eq(conversationTurns.conversationId, chat.id)).all()).toEqual([]);
    expect(db.select().from(conversations).where(eq(conversations.id, chat.id)).get()).toMatchObject({ status: "deleted" });
  });
  test("an expired trash entry is purged by the sweep, chat included", async () => {
    const { actor, session, chat } = workspace(); await deleteCodingSession(actor, session.id);
    db.update(codingSessions).set({ trashUntil: "2000-01-01T00:00:00.000Z" }).where(eq(codingSessions.id, session.id)).run();
    purgeExpired();
    expect(sessionRow(session.id)).toBeUndefined();
    expect(db.select().from(conversations).where(eq(conversations.id, chat.id)).get()!.status).toBe("deleted");
  });
  test("with the setting off the chat survives the purge, unlinked by the foreign key", async () => {
    setHouseholdSettingValue("coding.deletion_follows_conversation", false);
    const { actor, session, chat } = workspace(); await deleteCodingSession(actor, session.id); purgeNow(actor.id, session.id);
    expect(db.select().from(conversations).where(eq(conversations.id, chat.id)).get()).toMatchObject({ status: "open", codingSessionId: null });
  });
});

describe("person deletion", () => {
  test("leaves no coding data of that person and keeps another person's", () => {
    const mine = workspace(); const theirs = workspace(person("adult"));
    addTurn(mine.chat.id, mine.actor.id); addTurn(theirs.chat.id, theirs.actor.id);
    const at = new Date().toISOString();
    sqlite.query("INSERT INTO coding_messages (id, session_id, person_id, seq, role, parts, created_at, hlc) VALUES ('cmsg-a', ?, ?, 1, 'user', '[]', ?, ?)").run(mine.session.id, mine.actor.id, at, nextHlc());
    sqlite.query("INSERT INTO coding_messages (id, session_id, person_id, seq, role, parts, created_at, hlc) VALUES ('cmsg-b', ?, ?, 1, 'user', '[]', ?, ?)").run(theirs.session.id, theirs.actor.id, at, nextHlc());
    sqlite.query("INSERT INTO coding_queued_messages (id, session_id, person_id, text, position, created_at) VALUES ('cq-a', ?, ?, 'x', 1, ?)").run(mine.session.id, mine.actor.id, at);
    createSessionKey(mine.actor, mine.session.id, 3_600_000); createSessionKey(theirs.actor, theirs.session.id, 3_600_000);
    expect(getSessionRow(mine.actor.id, mine.session.id)).toBeTruthy();
    erasePersonData(mine.actor.id, []);
    const left = (table: string, col: string, v: string) => (sqlite.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`).get(v) as { n: number }).n;
    expect(left("coding_sessions", "person_id", mine.actor.id)).toBe(0);
    expect(left("coding_messages", "session_id", mine.session.id)).toBe(0);
    expect(left("coding_queued_messages", "session_id", mine.session.id)).toBe(0);
    expect(left("coding_events", "session_id", mine.session.id)).toBe(0);
    expect(left("api_keys", "session_id", mine.session.id)).toBe(0);
    expect(left("conversations", "person_id", mine.actor.id)).toBe(0);
    expect(left("conversation_turns", "conversation_id", mine.chat.id)).toBe(0);
    expect(left("coding_sessions", "person_id", theirs.actor.id)).toBe(1);
    expect(left("coding_messages", "session_id", theirs.session.id)).toBe(1);
    expect(left("api_keys", "session_id", theirs.session.id)).toBe(1);
    expect(left("conversation_turns", "conversation_id", theirs.chat.id)).toBe(1);
    expect(db.select().from(codingEvents).where(eq(codingEvents.sessionId, mine.session.id)).all()).toEqual([]);
    expect(db.select().from(codingQueuedMessages).all()).toEqual([]);
  });
});
