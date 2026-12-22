import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { codingSessions, conversations, people, sessions } from "@/db/schema";
import { conversationsRoutes } from "@/routes/conversations";
import { resetDb } from "../reset-db";

const app = new OpenAPIHono();
app.route("/api/conversations", conversationsRoutes);
const now = new Date().toISOString();
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const token = `token-${id}`;
  db.insert(sessions).values({ id: `auth-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex").toString(), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return token;
}
async function request(path: string, token: string, method = "GET", body?: unknown) {
  return app.request(`http://localhost/api/conversations${path}`, { method, headers: { cookie: `session=${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
function addCodingSession(id: string, personId: string) {
  db.insert(codingSessions).values({ id, personId, title: "Workspace", repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now }).run();
}
async function chat(token: string, mode = "chat") {
  const response = await request("", token, "POST", { surface: "chat", mode });
  return (await response.json()) as { id: string };
}

beforeEach(() => resetDb());
afterEach(() => resetDb());

describe("conversation coding workspace", () => {
  test("owner attaches own session and list/get summaries expose it", async () => {
    const token = addPerson("person-workowner", "owner");
    addCodingSession("code-own", "person-workowner");
    const conversation = await chat(token);
    expect((await request(`/${conversation.id}/workspace`, token, "PUT", { session_id: "code-own" })).status).toBe(200);
    expect(await (await request("", token)).text()).toContain('"coding_session_id":"code-own"');
    expect((await (await request(`/${conversation.id}`, token)).json() as { coding_session_id?: string | null }).coding_session_id).toBe("code-own");
  });
  test("teen and child cannot attach workspaces", async () => {
    for (const [id, role] of [["person-workteen", "teen"], ["person-workchild", "child"]] as const) {
      const token = addPerson(id, role); const conversation = await chat(token);
      expect((await request(`/${conversation.id}/workspace`, token, "PUT", { session_id: null })).status).toBe(403);
    }
  });
  test("another person's session is hidden as not found", async () => {
    const token = addPerson("person-workowner", "adult"); addPerson("person-workother", "adult");
    addCodingSession("code-other", "person-workother"); const conversation = await chat(token);
    expect((await request(`/${conversation.id}/workspace`, token, "PUT", { session_id: "code-other" })).status).toBe(404);
  });
  test("temporary conversation cannot attach a workspace", async () => {
    const token = addPerson("person-workowner", "adult"); const conversation = await chat(token, "temporary");
    expect((await request(`/${conversation.id}/workspace`, token, "PUT", { session_id: null })).status).toBe(400);
  });
  test("null detaches and a new session replaces the old attachment", async () => {
    const token = addPerson("person-workowner", "adult"); addCodingSession("code-one", "person-workowner"); addCodingSession("code-two", "person-workowner");
    const conversation = await chat(token);
    await request(`/${conversation.id}/workspace`, token, "PUT", { session_id: "code-one" });
    await request(`/${conversation.id}/workspace`, token, "PUT", { session_id: "code-two" });
    expect((db.select().from(conversations).all()[0]!).codingSessionId).toBe("code-two");
    await request(`/${conversation.id}/workspace`, token, "PUT", { session_id: null });
    expect(db.select().from(conversations).all()[0]!.codingSessionId).toBeNull();
  });
});
