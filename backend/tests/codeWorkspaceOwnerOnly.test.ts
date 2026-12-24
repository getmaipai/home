// CODE-08 C7: a workspace is the owner's alone and an adult's alone, on every read, not only in the list. An owner or admin may open a child's
// conversation, and a person demoted from adult to teen or child must not get their old workspace turns back, from them or from an admin.
import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, conversationTurns, conversations, people, sessions } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { conversationsRoutes } from "@/routes/conversations";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes);
const now = "2026-12-22T12:00:00.000Z";
const addPerson = (id: string, role: string) => { db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run(); return db.select().from(people).where(eq(people.id, id)).get()!; };
const demote = (id: string, role: string) => { db.update(people).set({ role }).where(eq(people.id, id)).run(); };
function addSession(id: string, personId: string) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now }).run();
}
let signIns = 0;
function cookieFor(personId: string): string {
  const token = `token-${personId}-${++signIns}`;
  db.insert(sessions).values({ id: `auth-${personId}-${signIns}`, personId, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return `session=${token}`;
}
const freshCookie = (personId: string) => cookieFor(personId);
const get = (cookie: string, path: string) => app.request(`http://localhost/api/conversations${path ? "/" + path : ""}`, { headers: { cookie } });
function turn(id: string, personId: string, conversationId: string, text: string) {
  db.insert(conversationTurns).values({ id, personId, surface: "chat", conversationId, userText: text, replyText: `${text} done`, answeredBy: null, source: "model", safetyFlagged: false, safetyAction: "allow", bare: false, minorSpeaker: false, createdAt: now, judgeStatus: "done", status: "done", hlc: "1:0:test" }).run();
}
/** An adult who has a workspace chat with one old turn in it. */
function adultWithWorkspace(personId: string) {
  const actor = addPerson(personId, "adult"); addSession(`s-${personId}`, actor.id);
  ensureWorkspaceConversation(actor, `s-${personId}`);
  const conv = db.select().from(conversations).where(eq(conversations.codingSessionId, `s-${personId}`)).get()!;
  turn(`coding:t-${personId}`, actor.id, conv.id, "workspacework");
  return { actor, conv };
}

beforeEach(() => { resetDb(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

describe("CODE-08 C7: owner only, adult only, on read", () => {
  test("the adult owner reads their own workspace turns", async () => {
    const { actor, conv } = adultWithWorkspace("person-ownerone");
    const res = await get(cookieFor(actor.id), `${conv.id}/turns`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).toContain("workspacework");
  });
  test("a person demoted to child no longer gets old workspace turns, nor does an admin who may open a child's chats", async () => {
    const { actor, conv } = adultWithWorkspace("person-demotedchild");
    const admin = addPerson("person-adminone", "admin");
    demote(actor.id, "child");
    const self = await get(cookieFor(actor.id), `${conv.id}/turns`);
    expect(self.status).toBe(404);
    expect(await self.text()).not.toContain("workspacework");
    const byAdmin = await get(cookieFor(admin.id), `${conv.id}/turns`);
    expect(byAdmin.status).toBe(404);
    expect(await byAdmin.text()).not.toContain("workspacework");
  });
  test("a person demoted to teen no longer gets old workspace turns, in the turns, the export, the list or the search", async () => {
    const { actor, conv } = adultWithWorkspace("person-demotedteen");
    demote(actor.id, "teen");
    const cookie = cookieFor(actor.id);
    for (const path of [`${conv.id}/turns`, `${conv.id}/export?format=txt`, `search/chats?q=workspacework`, ``]) {
      const res = await get(cookie, path);
      expect(await res.text(), path).not.toContain("workspacework");
    }
    expect((await get(cookie, `${conv.id}/turns`)).status).toBe(404);
    const list = await (await get(cookie, "")).json() as { id: string }[];
    expect(list.map((c) => c.id)).not.toContain(conv.id);
  });
  test("an admin never opens another adult's workspace turns", async () => {
    const { conv } = adultWithWorkspace("person-ownertwo");
    const admin = addPerson("person-admintwo", "admin");
    expect((await get(cookieFor(admin.id), `${conv.id}/turns`)).status).toBe(404);
  });
  test("an admin still reads a child's ordinary conversation (the gate is on workspaces only)", async () => {
    const child = addPerson("person-kidone", "child"); const admin = addPerson("person-adminthree", "admin");
    db.insert(conversations).values({ id: "conv-kidchat1", personId: child.id, surface: "chat", placement: "chat", mode: "chat", title: "kid", pinned: false, archived: false, status: "open", source: "hub", hlc: "1:0:testabc", createdAt: now, updatedAt: now }).run();
    turn("kid-turn", child.id, "conv-kidchat1", "homework");
    const res = await get(cookieFor(admin.id), "conv-kidchat1/turns");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("homework");
  });
  test("attach is refused to someone else's conversation, to a teen and to a child", async () => {
    const owner = addPerson("person-attachowner", "adult"); addSession("attach-s", owner.id);
    db.insert(conversations).values({ id: "conv-ownerchat", personId: owner.id, surface: "chat", placement: "chat", mode: "chat", title: "x", pinned: false, archived: false, status: "open", source: "hub", hlc: "1:0:testabc", createdAt: now, updatedAt: now }).run();
    const put = (cookie: string) => app.request("http://localhost/api/conversations/conv-ownerchat/workspace", { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ session_id: "attach-s" }) });
    const admin = addPerson("person-attachadmin", "admin"); const teen = addPerson("person-attachteen", "teen"); const child = addPerson("person-attachchild", "child");
    expect((await put(cookieFor(admin.id))).status).toBe(404);
    expect((await put(cookieFor(teen.id))).status).toBe(403);
    expect((await put(cookieFor(child.id))).status).toBe(403);
    expect(db.select().from(conversations).where(eq(conversations.id, "conv-ownerchat")).get()!.codingSessionId).toBeNull();
  });
});

describe("CODE-08 C7: every other reader of turns", () => {
  const post = (cookie: string, path: string) => app.request(`http://localhost/api/conversations/${path}`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
  async function setup(tag: string) {
    const { actor, conv } = adultWithWorkspace(`person-flatreader${tag}`);
    const admin = addPerson(`person-flatadmin${tag}`, "admin");
    return { actor, conv, admin };
  }
  for (const path of ["turns?person=", "export?person="]) {
    test(`the flat ${path.split("?")[0]} reader: an admin never gets an adult's workspace turns, a demoted owner does not get their own`, async () => {
      // The sign-in is cached per session, so a demoted person signs in again (a second cookie) after the change.
      const { actor, admin } = await setup(path[0] === "t" ? "t" : "e");
      expect(await (await get(cookieFor(admin.id), `${path}${actor.id}`)).text()).not.toContain("workspacework");
      expect(await (await get(cookieFor(actor.id), `${path}${actor.id}`)).text()).toContain("workspacework");
      demote(actor.id, "child");
      expect(await (await get(freshCookie(actor.id), `${path}${actor.id}`)).text()).not.toContain("workspacework");
      expect(await (await get(cookieFor(admin.id), `${path}${actor.id}`)).text()).not.toContain("workspacework");
    });
  }
  test("a demoted owner cannot fork or choose a workspace turn, nor seed a new chat from its summary", async () => {
    const { actor, conv } = await setup("f");
    db.update(conversations).set({ summary: "workspacesummary" }).where(eq(conversations.id, conv.id)).run();
    demote(actor.id, "teen"); const selfCookie = cookieFor(actor.id);
    expect((await post(selfCookie, `turns/coding:t-${actor.id}/fork`)).status).toBe(404);
    expect((await post(selfCookie, `turns/coding:t-${actor.id}/choose`)).status).toBe(404);
    const created = await app.request("http://localhost/api/conversations", { method: "POST", headers: { cookie: selfCookie, "content-type": "application/json" }, body: JSON.stringify({ carry_from: conv.id }) });
    expect(created.status).toBe(404);
  });
  test("an admin cannot choose a branch inside a demoted child's workspace chat", async () => {
    const { actor, admin } = await setup("c");
    demote(actor.id, "child"); const adminCookie = cookieFor(admin.id);
    expect((await post(adminCookie, `turns/coding:t-${actor.id}/choose`)).status).toBe(404);
  });
});
