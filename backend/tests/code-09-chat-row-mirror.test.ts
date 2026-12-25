// CODE-09 slice 4 (reachability checklist, rename, pin, archive): the chat list's own row actions, sent to the real conversation route,
// reach the session behind a workspace chat, so the Code screen (kept during the bridge) and the chat Code filter never disagree.
import { beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, conversations, people, sessions } from "@/db/schema";
import { setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { setHouseholdSettingValue } from "@/lib/settings";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { createConversation } from "@/lib/conversationHistory";
import { conversationsRoutes } from "@/routes/conversations";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes);
const now = "2026-12-25T12:00:00.000Z";
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
}
function addSession(id: string, personId: string, state: "idle" | "working" = "idle") {
  db.insert(codingSessions).values({ id, personId, title: id, repo: { kind: "none", base_branch: "main", work_branch: "w" }, environmentId: "cenv-local01", mode: "ask", state, tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now }).run();
}
function signIn(actor: PersonRow): string {
  const token = `token-${actor.id}`;
  db.insert(sessions).values({ id: `auth-${actor.id}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return `session=${token}`;
}
beforeEach(() => { resetDb(); setCodeTranscriptShadowForTest(null); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

const patch = (cookie: string, id: string, body: unknown) => app.request(`http://localhost/api/conversations/${id}`, { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
function chatOf(actor: PersonRow, sessionId: string): string {
  expect(ensureWorkspaceConversation(actor, sessionId)).toBe(true);
  return db.select().from(conversations).where(eq(conversations.codingSessionId, sessionId)).get()!.id;
}
const session = (id: string) => db.select().from(codingSessions).where(eq(codingSessions.id, id)).get()!;

test("rename, pin and archive from the chat list land on the session behind a workspace chat, and undo lands too", async () => {
  const actor = addPerson("person-chatmirrorxxxxx", "adult"); const cookie = signIn(actor);
  addSession("csess-chatmir01", actor.id);
  const chatId = chatOf(actor, "csess-chatmir01");
  expect((await patch(cookie, chatId, { title: "Wire the lamp" })).status).toBe(200);
  expect(session("csess-chatmir01").title).toBe("Wire the lamp");
  expect((await patch(cookie, chatId, { pinned: true })).status).toBe(200);
  expect(session("csess-chatmir01").pinnedAt).not.toBeNull();
  expect((await patch(cookie, chatId, { archived: true })).status).toBe(200);
  expect(session("csess-chatmir01").archivedAt).not.toBeNull();
  expect((await patch(cookie, chatId, { archived: false, pinned: false })).status).toBe(200);
  expect(session("csess-chatmir01").archivedAt).toBeNull();
  expect(session("csess-chatmir01").pinnedAt).toBeNull();
});

test("an ordinary chat is untouched by the mirror, and a pin alone never rewrites the session title", async () => {
  const actor = addPerson("person-chatmirrorxxxxx", "adult"); const cookie = signIn(actor);
  addSession("csess-chatmir02", actor.id);
  const chatId = chatOf(actor, "csess-chatmir02");
  const made = createConversation(actor);
  if (!made.ok) throw new Error("setup");
  const plainId = made.value.id;
  expect((await patch(cookie, plainId, { pinned: true })).status).toBe(200);
  expect(db.select().from(conversations).where(eq(conversations.id, plainId)).get()!.pinned).toBe(true);
  expect((await patch(cookie, chatId, { pinned: true })).status).toBe(200);
  expect(session("csess-chatmir02").title).toBe("csess-chatmir02");
});
