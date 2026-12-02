// STACK-RELAY-01: /api/stack/relay/*, the one generic relay to the Stack's `/stack/v1/*`. The Stack is a scripted fetch.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { relayTarget } from "@/routes/stackRelay";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let calls: Array<{ method: string; path: string; body: string | null }> = [];
beforeEach(() => {
  resetDb(); calls = [];
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? "GET", path: url.pathname + url.search, body: typeof init?.body === "string" ? init.body : null });
    if (url.pathname === "/healthz") return Response.json({ ok: true, version: "v0.3.6" });
    if (url.pathname === "/stack/v1/notify/refused") return Response.json({ error: "No such notifier.", code: "not_found" }, { status: 404 });
    return Response.json({ ok: true });
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); });

async function admin() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const BASE = "/api/stack/relay";
const asked = () => calls.filter((call) => call.path !== "/healthz").map((call) => `${call.method} ${call.path}`);

describe("relayTarget", () => {
  test("maps a tail to a Stack path and refuses traversal, odd characters and the Stack's own sign-in routes", () => {
    expect(relayTarget("notify/notifiers")).toBe("/stack/v1/notify/notifiers");
    expect(relayTarget("notify/log?limit=100")).toBe("/stack/v1/notify/log?limit=100");
    for (const bad of ["", "../x", "notify/../admin", "notify//..", "a b", "admin/password", "Admin/x", "app-keys", "helper/ask", "downloads/t", "admin-access"]) expect(relayTarget(bad)).toBeNull();
  });
});

describe("Stack relay", () => {
  test("signed out is 401, a plain adult is 403, and nothing reaches the Stack", async () => {
    const { client, actor } = await admin();
    expect((await new TestClient().get(`${BASE}/notify/notifiers`)).status).toBe(401);
    db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    expect((await client.get(`${BASE}/notify/notifiers`)).status).toBe(403);
    expect(asked()).toHaveLength(0);
  });

  test("an admin's read, write and delete pass through to the same path, with the body unchanged", async () => {
    const { client } = await admin();
    expect((await client.get(`${BASE}/notify/notifiers`)).status).toBe(200);
    expect((await client.post(`${BASE}/notify/notifiers`, { kind: "ntfy", name: "Phone" })).status).toBe(200);
    expect((await client.delete(`${BASE}/notify/notifiers/n1`)).status).toBe(200);
    expect(asked()).toEqual(["GET /stack/v1/notify/notifiers", "POST /stack/v1/notify/notifiers", "DELETE /stack/v1/notify/notifiers/n1"]);
    expect(calls.find((call) => call.method === "POST")!.body).toBe(JSON.stringify({ kind: "ntfy", name: "Phone" }));
  });

  test("the Stack's own refusal comes back whole", async () => {
    const { client } = await admin();
    const answer = await client.get(`${BASE}/notify/refused`);
    expect(answer.status).toBe(404);
    expect(((await answer.json()) as { error: string }).error).toBe("No such notifier.");
  });

  test("the Stack's admin account, app keys and helper are refused before the Stack is asked", async () => {
    const { client } = await admin();
    expect((await client.post(`${BASE}/admin/password`, { current: "a", next: "b" })).status).toBe(404);
    expect((await client.get(`${BASE}/app-keys`)).status).toBe(404);
    expect((await client.post(`${BASE}/helper/ask`, {})).status).toBe(404);
    expect(asked()).toHaveLength(0);
  });
});
