// CODE-09 find in session: GET /api/conversations/search/chats?conversation_id=<id> searches one chat only (a workspace chat included), for its owner only.
// Without the parameter nothing changes. A minor keeps seeing no workspace chat at all, and a conversation id that is not theirs finds nothing.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { codingSessions, conversations, conversationTurns, people, sessions } from "@/db/schema";
import { conversationsRoutes } from "@/routes/conversations";
import { nextHlc } from "@/lib/hlc";
import { setHouseholdSettingValue } from "@/lib/settings";
import { newConversationTurnId } from "@/lib/id";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono();
app.route("/api/conversations", conversationsRoutes);
const now = new Date().toISOString();

function addPerson(id: string, role: string, birthdate?: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test", ...(birthdate ? { birthdate } : {}) } as never).run();
  const token = `token-${id}`;
  db.insert(sessions).values({ id: `session-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex").toString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
function addSession(id: string, personId: string) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: { kind: "none", base_branch: "main", work_branch: "w" }, environmentId: "cenv-local01", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now }).run();
}
function chat(personId: string, id: string, title: string, extra: Partial<typeof conversations.$inferInsert> = {}) {
  db.insert(conversations).values({ id, personId, surface: "chat", title, hlc: nextHlc(), createdAt: now, updatedAt: now, ...extra }).run();
}
let tick = 0;
function turn(personId: string, conversationId: string, userText: string, replyText = "ok") {
  const id = newConversationTurnId();
  db.insert(conversationTurns).values({ id, personId, surface: "chat", conversationId, userText, replyText, source: "model", safetyAction: "allow", createdAt: new Date(1_700_000_000_000 + tick++ * 1000).toISOString(), hlc: nextHlc() } as never).run();
  return id;
}
type Body = { chats: Array<{ id: string }>; messages: Array<{ conversation_id: string; turn_id: string; message_id: string }>; next_offset: number | null };
async function search(token: string, query: string) {
  const res = await app.request(`http://localhost/api/conversations/search/chats?${query}`, { headers: { cookie: `session=${token}` } });
  return { status: res.status, body: (await res.json()) as Body };
}
// P3-FO-16: coding chats are searched only for a person Code admits, so the household has Code on for its adults.
beforeEach(() => { resetDb(); tick = 0; setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });
afterEach(() => resetDb());

describe("CODE-09: find in session", () => {
  test("with conversation_id only that chat's messages come back, and no title rows", async () => {
    const token = addPerson("person-ownerone", "adult");
    addSession("csess-one", "person-ownerone");
    chat("person-ownerone", "c-work", "Fix the zanzibar build", { codingSessionId: "csess-one" });
    chat("person-ownerone", "c-other", "Other");
    const mine = turn("person-ownerone", "c-work", "why does the zanzibar build fail", "the lockfile");
    turn("person-ownerone", "c-other", "zanzibar elsewhere");
    const all = await search(token, "q=zanzibar");
    expect(all.body.messages.map((m) => m.conversation_id).sort()).toEqual(["c-other", "c-work"]);
    const scoped = await search(token, "q=zanzibar&conversation_id=c-work");
    expect(scoped.status).toBe(200);
    expect(scoped.body.chats).toEqual([]);
    expect(scoped.body.messages.map((m) => m.turn_id)).toEqual([mine]);
  });

  test("another person's conversation id finds nothing", async () => {
    const token = addPerson("person-ownerone", "adult");
    addPerson("person-ownertwo", "adult");
    chat("person-ownertwo", "c-theirs", "Theirs");
    turn("person-ownertwo", "c-theirs", "zanzibar secrets");
    const scoped = await search(token, "q=zanzibar&conversation_id=c-theirs");
    expect(scoped.body.messages).toEqual([]);
  });

  test("a minor finds nothing in a workspace chat even by its id", async () => {
    const year = new Date().getFullYear() - 14;
    const token = addPerson("person-teenone", "member", `${year}-01-01`);
    addSession("csess-teen", "person-teenone");
    chat("person-teenone", "c-teenwork", "Teen work", { codingSessionId: "csess-teen" });
    turn("person-teenone", "c-teenwork", "zanzibar build");
    const scoped = await search(token, "q=zanzibar&conversation_id=c-teenwork");
    expect(scoped.body.messages).toEqual([]);
    expect(scoped.body.chats).toEqual([]);
  });
});
