// CONN-UI-03: /api/connections/stack/*, the forwarder for the shared Connections page. The Stack is a scripted fetch.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let calls: Array<{ method: string; path: string; search: string; body: unknown }> = [];
beforeEach(() => {
  resetDb(); calls = [];
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? "GET", path: url.pathname, search: url.search, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (url.pathname.endsWith("/missing")) return Response.json({ error: "No such connection.", code: "not_found" }, { status: 404 });
    return Response.json({ connections: [], ok: true });
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); });

async function admin() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const BASE = "/api/connections/stack";

describe("connections forwarder", () => {
  test("signed out is 401, a plain adult is 403, and nothing reaches the Stack", async () => {
    const { client, actor } = await admin();
    expect((await new TestClient().get(`${BASE}/connections`)).status).toBe(401);
    db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    expect((await client.get(`${BASE}/connections`)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  test("an admin's calls reach the matching Stack path with the query and body unchanged", async () => {
    const { client } = await admin();
    expect((await client.get(`${BASE}/connections`)).status).toBe(200);
    expect((await client.get(`${BASE}/egress/resolve?purpose=browser.session`)).status).toBe(200);
    expect((await client.post(`${BASE}/connections/abc/pause`, {})).status).toBe(200);
    expect(calls.map((call) => `${call.method} ${call.path}${call.search}`)).toEqual(["GET /stack/v1/connections", "GET /stack/v1/egress/resolve?purpose=browser.session", "POST /stack/v1/connections/abc/pause"]);
  });

  test("a path outside the list is refused and nothing reaches the Stack", async () => {
    const { client } = await admin();
    for (const path of ["/browser/sessions", "/choices", "/connections/a/b/c", "/egress/fetch"]) expect((await client.get(`${BASE}${path}`)).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  test("the Stack's refusal sentence and status pass through", async () => {
    const { client } = await admin();
    const res = await client.delete(`${BASE}/connections/missing`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toBe("No such connection.");
  });
});
