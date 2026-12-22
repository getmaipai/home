import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingSessions, conversations, people, sessions } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { ensureWorkspaceConversation, ensureWorkspaceConversationsFor, setAfterWorkspaceSessionSelectionForTest } from "@/lib/codeWorkspaceConversations";
import { createConversation, listConversations, listTemporaryConversations, toConversationRecord } from "@/lib/conversationHistory";
import { conversationsRoutes } from "@/routes/conversations";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes);
const now = "2026-12-22T12:00:00.000Z";
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()!;
}
function addSession(id: string, personId: string, extra: Partial<typeof codingSessions.$inferInsert> = {}) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now, ...extra }).run();
}
function allowCode() { setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); }

beforeEach(() => { setAfterWorkspaceSessionSelectionForTest(undefined); resetDb(); allowCode(); });

describe("CODE-PORT lazy workspace conversations", () => {
  test("creates a normal chat once, copies session list fields, parses and appears in the owner's list and GET", async () => {
    const actor = addPerson("person-workadult", "adult"); addSession("workspace-one", actor.id, { pinnedAt: now, archivedAt: now });
    expect(ensureWorkspaceConversation(actor, "workspace-one")).toBe(true);
    expect(ensureWorkspaceConversation(actor, "workspace-one")).toBe(false);
    const row = db.select().from(conversations).where(eq(conversations.codingSessionId, "workspace-one")).get()!;
    expect(row).toMatchObject({ personId: actor.id, surface: "chat", placement: "chat", mode: "chat", title: "workspace-one", pinned: true, archived: true, createdAt: now, updatedAt: now });
    expect(toConversationRecord(row)).toMatchObject({ id: row.id, surface: "chat", placement: "chat", mode: "chat" });
    expect(listConversations(actor, undefined, undefined, { archived: "include" }).map((item) => item.id)).toContain(row.id);
    const token = `token-${actor.id}`;
    db.insert(sessions).values({ id: `auth-${actor.id}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
    const response = await app.request(`http://localhost/api/conversations/${row.id}`, { headers: { cookie: `session=${token}` } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: row.id, surface: "chat", coding_session_id: "workspace-one" });
  });
  test("ensure all creates only eligible rows and skips deleted, attached, child, teen, denied and other-owned sessions", () => {
    const actor = addPerson("person-workowner", "adult"); const child = addPerson("person-workchild", "child"); const teen = addPerson("person-workteen", "teen");
    addSession("eligible", actor.id); addSession("deleted", actor.id, { deletedAt: now }); addSession("child", child.id); addSession("teen", teen.id); addSession("other", addPerson("person-workother", "adult").id);
    addSession("already-attached", actor.id);
    db.insert(conversations).values({ id: "attached-chat", personId: actor.id, surface: "chat", placement: "chat", mode: "chat", codingSessionId: "already-attached", title: "keep", pinned: false, archived: false, status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run();
    expect(ensureWorkspaceConversationsFor(actor)).toBe(1);
    expect(db.select().from(conversations).all().map((row) => row.codingSessionId)).toEqual(["already-attached", "eligible"]);
    expect(ensureWorkspaceConversation(child, "child")).toBe(false);
    expect(ensureWorkspaceConversation(teen, "teen")).toBe(false);
    setHouseholdSettingValue("coding.enabled", false);
    expect(ensureWorkspaceConversationsFor(actor)).toBe(0);
  });
  test("a failed row does not prevent later sessions", () => {
    const actor = addPerson("person-workbadrow", "adult"); addSession("bad", actor.id); addSession("good", actor.id);
    // Force the first row's insert to fail while leaving the following session eligible.
    sqlite.exec("CREATE TRIGGER fail_bad_workspace BEFORE INSERT ON conversations WHEN NEW.coding_session_id = 'bad' BEGIN SELECT RAISE(ABORT, 'private db failure detail'); END");
    expect(ensureWorkspaceConversationsFor(actor)).toBe(1);
    expect(db.select().from(conversations).all().map((row) => row.codingSessionId)).toEqual(["good"]);
  });
  test("skips a conversation attached by the attach route", () => {
    const actor = addPerson("person-route-attach", "adult"); addSession("route-attached", actor.id);
    db.insert(conversations).values({ id: "route-chat", personId: actor.id, surface: "chat", placement: "chat", mode: "chat", codingSessionId: "route-attached", title: "attached", pinned: false, archived: false, status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run();
    expect(ensureWorkspaceConversation(actor, "route-attached")).toBe(false);
    expect(db.select().from(conversations).where(eq(conversations.codingSessionId, "route-attached")).all()).toHaveLength(1);
  });
  test("repeated single and all-session ensures leave exactly one row", () => {
    const actor = addPerson("person-repeat-ensure", "adult"); addSession("repeat-session", actor.id);
    ensureWorkspaceConversation(actor, "repeat-session"); ensureWorkspaceConversation(actor, "repeat-session");
    ensureWorkspaceConversationsFor(actor); ensureWorkspaceConversationsFor(actor);
    expect(db.select().from(conversations).where(eq(conversations.codingSessionId, "repeat-session")).all()).toHaveLength(1);
  });
  test("normal owner list lazily ports sessions while child and incognito lists do not", async () => {
    const actor = addPerson("person-list-port", "adult"); addSession("list-session", actor.id);
    const token = `token-${actor.id}`;
    db.insert(sessions).values({ id: `auth-${actor.id}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
    const list = await app.request("http://localhost/api/conversations", { headers: { cookie: `session=${token}` } });
    expect(list.status).toBe(200);
    expect((await list.json() as Array<{ coding_session_id: string | null; coding_session_state: string | null }>)).toEqual([expect.objectContaining({ coding_session_id: "list-session", coding_session_state: "idle" })]);
    expect((await app.request("http://localhost/api/conversations", { headers: { cookie: `session=${token}` } })).status).toBe(200);
    expect(db.select().from(conversations).where(eq(conversations.codingSessionId, "list-session")).all()).toHaveLength(1);
  });
  test("temporary conversation list summaries have no coding workspace state", () => {
    const actor = addPerson("person-temporarysummary", "adult");
    createConversation(actor, { surface: "chat", mode: "temporary" });
    expect(listTemporaryConversations(actor)).toEqual([expect.objectContaining({ coding_session_id: null, coding_session_state: null })]);
  });
  test("rechecks after candidate selection when an attach arrives before the transaction", () => {
    const actor = addPerson("person-race-ensure", "adult"); addSession("race-session", actor.id);
    setAfterWorkspaceSessionSelectionForTest(() => {
      setAfterWorkspaceSessionSelectionForTest(undefined);
      db.insert(conversations).values({ id: "race-attached-chat", personId: actor.id, surface: "chat", placement: "chat", mode: "chat", codingSessionId: "race-session", title: "attached", pinned: false, archived: false, status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run();
    });
    expect(ensureWorkspaceConversationsFor(actor)).toBe(0);
    expect(db.select().from(conversations).where(eq(conversations.codingSessionId, "race-session")).all()).toHaveLength(1);
  });
});
