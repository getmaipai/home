// Rule 12 step 11: Code history as a filtered view of chat: ?kind=workspace on the chat list, the session-to-chat helper and its route, and the
// pin, archive and rename of the old Code screen carried over to the chat.
import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages, codingSessions, conversations, people, sessions } from "@/db/schema";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { setHouseholdSettingValue } from "@/lib/settings";
import { ensureWorkspaceConversation, workspaceConversationForSession } from "@/lib/codeWorkspaceConversations";
import { createConversation, listConversationPage, listConversationTurns } from "@/lib/conversationHistory";
import { renameSession, setSessionArchived, setSessionPinned } from "@/lib/codingSessions";
import { conversationsRoutes } from "@/routes/conversations";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import type { PersonRow } from "@/types";
import { __clearSessionCacheForTests } from "@/middleware/auth";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes); app.route("/api/code/sessions", codingSessionsRoutes);
const now = "2026-12-22T12:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(now) + minutes * 60_000).toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
}
function addSession(id: string, personId: string, extra: Partial<typeof codingSessions.$inferInsert> = {}) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now, ...extra }).run();
}
function signIn(actor: PersonRow): string {
  const token = `token-${actor.id}`;
  db.insert(sessions).values({ id: `auth-${actor.id}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return `session=${token}`;
}
beforeEach(() => { resetDb(); setCodeTranscriptShadowForTest(null); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

describe("the chat list's Code filter", () => {
  test("lists workspace chats only: pinned first, then newest session activity, archived hidden, with the state and the unread flag", () => {
    const actor = addPerson("person-filterownerxxxxxx", "adult");
    addSession("s-old", actor.id, { lastActivityAt: at(1) });
    addSession("s-new", actor.id, { lastActivityAt: at(30), lastOpenedAt: at(10) }); // settled after the owner last looked: unread
    addSession("s-pin", actor.id, { lastActivityAt: at(2), pinnedAt: at(3) });
    addSession("s-arch", actor.id, { lastActivityAt: at(40), archivedAt: at(41) });
    addSession("s-work", actor.id, { lastActivityAt: at(20), state: "working" });
    for (const id of ["s-old", "s-new", "s-pin", "s-arch", "s-work"]) ensureWorkspaceConversation(actor, id);
    createConversation(actor, { surface: "chat" }); // a plain chat never shows in the Code view
    const page = listConversationPage(actor, undefined, undefined, { kind: "workspace" }, { limit: 30 });
    expect(page.items.map((item) => item.coding_session_id)).toEqual(["s-pin", "s-new", "s-work", "s-old"]);
    expect(page.items.map((item) => (item as { coding_session_unread?: boolean }).coding_session_unread)).toEqual([false, true, false, false]);
    expect(page.items.map((item) => item.coding_session_state)).toEqual(["idle", "idle", "working", "idle"]);
    const withArchived = listConversationPage(actor, undefined, undefined, { kind: "workspace", archived: "include" }, { limit: 30 });
    expect(withArchived.items.map((item) => item.coding_session_id)).toContain("s-arch");
    // the plain list is unchanged: workspace and plain chats together
    expect(listConversationPage(actor, undefined, undefined, {}, { limit: 30 }).items.length).toBeGreaterThan(page.items.length);
  });
  test("pages with a cursor and never lists a trashed session", () => {
    const actor = addPerson("person-filterpagingxxxxxx", "adult");
    for (let i = 0; i < 5; i++) addSession(`s-${i}`, actor.id, { lastActivityAt: at(i) });
    addSession("s-gone", actor.id, { lastActivityAt: at(99), deletedAt: at(100) });
    for (let i = 0; i < 5; i++) ensureWorkspaceConversation(actor, `s-${i}`);
    const first = listConversationPage(actor, undefined, undefined, { kind: "workspace" }, { limit: 3 });
    const second = listConversationPage(actor, undefined, undefined, { kind: "workspace" }, { limit: 3, cursor: first.nextCursor });
    expect([...first.items, ...second.items].map((item) => item.coding_session_id)).toEqual(["s-4", "s-3", "s-2", "s-1", "s-0"]);
    expect(second.nextCursor).toBeNull();
  });
  test("the route takes ?kind=workspace, refuses another kind, and answers an empty list as an empty page", async () => {
    const actor = addPerson("person-filterroutexxxxxx", "adult"); const cookie = signIn(actor);
    const empty = await app.request("http://localhost/api/conversations?kind=workspace&limit=30", { headers: { cookie } });
    expect(empty.status).toBe(200); expect(await empty.json()).toEqual({ items: [], next_cursor: null });
    addSession("s-route", actor.id);
    const res = await app.request("http://localhost/api/conversations?kind=workspace&limit=30", { headers: { cookie } });
    const body = await res.json() as { items: Array<{ coding_session_id: string }> };
    expect(body.items.map((item) => item.coding_session_id)).toEqual(["s-route"]); // the list backfills the chat first
    expect((await app.request("http://localhost/api/conversations?kind=other", { headers: { cookie } })).status).toBe(400);
  });
  test("a child, a teen and a person viewing someone else's list never get a workspace row", () => {
    const owner = addPerson("person-filterselfxxxxxx", "owner"); const child = addPerson("person-filterchildxxxxxx", "child");
    addSession("s-own", owner.id); ensureWorkspaceConversation(owner, "s-own");
    expect(listConversationPage(child, undefined, undefined, { kind: "workspace" }, { limit: 30 }).items).toEqual([]);
    expect(listConversationPage(owner, child.id, undefined, { kind: "workspace" }, { limit: 30 }).items).toEqual([]);
    expect(listConversationPage(owner, undefined, undefined, { kind: "workspace" }, { limit: 30 }).items).toHaveLength(1);
  });
});

describe("the old session id to chat helper and its route", () => {
  test("maps a live own session to its chat, makes one when none exists yet, and answers null for every other case alike", () => {
    const actor = addPerson("person-mapownerxxxxxx", "adult"); const other = addPerson("person-mapotherxxxxxx", "adult"); const child = addPerson("person-mapchildxxxxxx", "child");
    addSession("s-mine", actor.id); addSession("s-theirs", other.id); addSession("s-trash", actor.id, { deletedAt: at(1) }); addSession("s-child", child.id);
    expect(db.select().from(conversations).all()).toHaveLength(0);
    const id = workspaceConversationForSession(actor, "s-mine");
    expect(id).toBe(db.select().from(conversations).where(eq(conversations.codingSessionId, "s-mine")).get()!.id);
    expect(workspaceConversationForSession(actor, "s-mine")).toBe(id); // the same chat on a second ask
    expect(workspaceConversationForSession(actor, "s-theirs")).toBeNull();
    expect(workspaceConversationForSession(actor, "s-trash")).toBeNull();
    expect(workspaceConversationForSession(actor, "csess-nothere")).toBeNull();
    expect(workspaceConversationForSession(child, "s-child")).toBeNull();
    expect(db.select().from(conversations).all()).toHaveLength(1);
  });
  test("GET /api/code/sessions/:id/conversation answers { conversation_id }, 404 for a miss, 401 signed out", async () => {
    const actor = addPerson("person-maproutexxxxxx", "adult"); const cookie = signIn(actor);
    addSession("csess-route01", actor.id);
    const res = await app.request("http://localhost/api/code/sessions/csess-route01/conversation", { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ conversation_id: db.select().from(conversations).where(eq(conversations.codingSessionId, "csess-route01")).get()!.id });
    expect((await app.request("http://localhost/api/code/sessions/csess-nothere/conversation", { headers: { cookie } })).status).toBe(404);
    expect((await app.request("http://localhost/api/code/sessions/csess-route01/conversation")).status).toBe(401);
  });
});

describe("CODE-08 C20: the old-link lookups refuse a demoted owner exactly as they refuse an unknown id", () => {
  const bytes = async (res: Response) => ({ status: res.status, type: res.headers.get("content-type"), body: await res.text() });
  const setRole = (id: string, role: string) => { db.update(people).set({ role }).where(eq(people.id, id)).run(); __clearSessionCacheForTests(); };
  function seed() {
    const owner = addPerson("person-c20ownerxxxxxxxx", "adult"); const admin = addPerson("person-c20adminxxxxxxxx", "admin"); const child = addPerson("person-c20childxxxxxxxx", "child");
    addSession("csess-c20own01", owner.id); addSession("csess-c20child1", child.id);
    const chat = workspaceConversationForSession(owner, "csess-c20own01")!; // the chat exists BEFORE the demotion
    expect(chat).toBeTruthy();
    return { owner, admin, child, chat };
  }
  const lookup = (cookie: string, id: string) => app.request(`http://localhost/api/code/sessions/${id}/conversation`, { headers: { cookie } });
  const byWorkspace = (cookie: string, id: string) => app.request(`http://localhost/api/conversations/by-workspace/${id}`, { headers: { cookie } });

  test("session lookup: unknown id, non-owner, admin on a child's session, and an owner demoted to teen or child are byte-identical 404s; the adult owner still gets the id", async () => {
    const { owner, admin, child, chat } = seed();
    const ownerCookie = signIn(owner); const adminCookie = signIn(admin);
    const ok = await lookup(ownerCookie, "csess-c20own01");
    expect(ok.status).toBe(200); expect(await ok.json()).toEqual({ conversation_id: chat });
    const unknown = await bytes(await lookup(ownerCookie, "csess-nothere"));
    expect(unknown.status).toBe(404);
    expect(await bytes(await lookup(adminCookie, "csess-c20own01"))).toEqual(unknown); // non-owner
    expect(await bytes(await lookup(adminCookie, "csess-c20child1"))).toEqual(unknown); // admin on a child's session
    for (const role of ["teen", "child"]) {
      setRole(owner.id, role);
      const refused = await bytes(await lookup(ownerCookie, "csess-c20own01"));
      expect(refused).toEqual(unknown);
      expect(refused.body).not.toContain(chat);
    }
    void child;
  });
  test("the lookup runs the same statements for a refused id as for an unknown one", () => {
    const { owner, admin } = seed();
    setRole(owner.id, "teen");
    const demoted = db.select().from(people).where(eq(people.id, owner.id)).get()! as PersonRow;
    const count = (fn: () => unknown) => { const orig = sqlite.prepare.bind(sqlite); let n = 0; (sqlite as { prepare: unknown }).prepare = (...a: [string]) => { n++; return orig(...a); }; try { fn(); } finally { (sqlite as { prepare: unknown }).prepare = orig; } return n; };
    const unknownN = count(() => workspaceConversationForSession(demoted, "csess-nothere"));
    expect(unknownN).toBeGreaterThan(0);
    expect(count(() => workspaceConversationForSession(demoted, "csess-c20own01"))).toBe(unknownN);
    expect(count(() => workspaceConversationForSession(admin, "csess-c20own01"))).toBe(unknownN);
  });
  test("by-workspace: a demoted owner gets the same 404 as an unknown id and the adult owner still gets the id", async () => {
    const { owner, admin, chat } = seed();
    const cookie = signIn(owner);
    const ok = await byWorkspace(cookie, "csess-c20own01");
    expect(ok.status).toBe(200); expect(await ok.json()).toEqual({ conversation_id: chat });
    const unknown = await bytes(await byWorkspace(cookie, "csess-nothere"));
    expect(unknown.status).toBe(404);
    expect(await bytes(await byWorkspace(signIn(admin), "csess-c20own01"))).toEqual(unknown);
    setRole(owner.id, "teen");
    expect(await bytes(await byWorkspace(cookie, "csess-c20own01"))).toEqual(unknown);
    setRole(owner.id, "child");
    expect(await bytes(await byWorkspace(cookie, "csess-c20own01"))).toEqual(unknown);
  });
  test("a trashed session answers the same 404 as an unknown id", async () => {
    const { owner } = seed(); const cookie = signIn(owner);
    db.update(codingSessions).set({ deletedAt: at(5) }).where(eq(codingSessions.id, "csess-c20own01")).run();
    const unknown = await bytes(await lookup(cookie, "csess-nothere"));
    expect(await bytes(await lookup(cookie, "csess-c20own01"))).toEqual(unknown);
  });
});

describe("a workspace chat opened from the chat list", () => {
  test("shows a session the job has not moved yet (the open copies it), shows a moved one once, and falls back to nothing when the move is off", () => {
    const actor = addPerson("person-historyopenxxxxxx", "adult"); addSession("s-hist", actor.id); ensureWorkspaceConversation(actor, "s-hist");
    appendCodingMessage({ sessionId: "s-hist", personId: actor.id, role: "user", parts: [{ type: "text", text: "first question" }] });
    appendCodingMessage({ sessionId: "s-hist", personId: actor.id, role: "agent", parts: [{ type: "text", text: "first answer" }] });
    const chatId = workspaceConversationForSession(actor, "s-hist")!;
    setHouseholdSettingValue("coding.transcript_shadow", false);
    expect(listConversationTurns(actor, chatId)).toMatchObject({ ok: true, value: [] });
    setHouseholdSettingValue("coding.transcript_shadow", true);
    const opened = listConversationTurns(actor, chatId);
    expect(opened.ok && opened.value.map((row) => [row.userText, row.replyText])).toEqual([["first question", "first answer"]]);
    const again = listConversationTurns(actor, chatId);
    expect(again.ok && again.value).toHaveLength(1); // not copied twice
    expect(db.select().from(codingMessages).all()).toHaveLength(2); // the old messages are untouched
  });
});

describe("pin, archive and rename on the old Code screen carry over to the chat", () => {
  test("each change lands on the session's chat", () => {
    const actor = addPerson("person-mirrorxxxxxx", "adult"); addSession("csess-mirror01", actor.id, { repo: { kind: "none", base_branch: "main", work_branch: "w" }, environmentId: "cenv-local01" }); ensureWorkspaceConversation(actor, "csess-mirror01");
    const chat = () => db.select().from(conversations).where(eq(conversations.codingSessionId, "csess-mirror01")).get()!;
    setSessionPinned(actor, "csess-mirror01", true); expect(chat().pinned).toBe(true);
    setSessionArchived(actor, "csess-mirror01", true); expect(chat().archived).toBe(true);
    setSessionArchived(actor, "csess-mirror01", false); expect(chat().archived).toBe(false);
    renameSession(actor, "csess-mirror01", "Wire the lamp"); expect(chat().title).toBe("Wire the lamp");
    setSessionPinned(actor, "csess-mirror01", false); expect(chat().pinned).toBe(false);
  });
});
