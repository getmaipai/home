// STACK-SELFUPDATE-HOME-01: /api/stack/self-update/*, the forwarder for the Stack's own update screen. The Stack is a scripted fetch.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

let calls: Array<{ method: string; path: string; body: unknown }> = [];
beforeEach(() => {
  resetDb(); calls = [];
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? "GET", path: url.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (url.pathname.endsWith("/apply")) return Response.json({ error: "This Stack was installed by Home. Update it from Home's installer.", code: "not_managed" }, { status: 409 });
    return Response.json({ managed: true, installed: "v0.2.3", available: null });
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); });

async function admin() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const BASE = "/api/stack/self-update";

describe("Stack self-update forwarder", () => {
  test("signed out is 401, a plain adult is 403, and nothing reaches the Stack", async () => {
    const { client, actor } = await admin();
    expect((await new TestClient().get(BASE)).status).toBe(401);
    db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    expect((await client.get(BASE)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  test("an admin's read, check and rollback reach the Stack's routes with the body unchanged", async () => {
    const { client } = await admin();
    expect((await client.get(BASE)).status).toBe(200);
    expect((await client.post(`${BASE}/check`, { force: true })).status).toBe(200);
    expect((await client.post(`${BASE}/rollback`, {})).status).toBe(200);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(["GET /stack/v1/self-update", "POST /stack/v1/self-update/check", "POST /stack/v1/self-update/rollback"]);
    expect(calls[1]!.body).toEqual({ force: true });
  });

  test("the Stack's refusal sentence and status pass through, and other paths and methods are refused locally", async () => {
    const { client } = await admin();
    const res = await client.post(`${BASE}/apply`, { tag: "v0.2.4" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("This Stack was installed by Home. Update it from Home's installer.");
    calls = [];
    expect((await client.get(`${BASE}/apply`)).status).toBe(404);
    expect((await client.post(`${BASE}/other`, {})).status).toBe(404);
    expect((await client.delete(BASE)).status).toBe(404);
    expect(calls).toHaveLength(0);
  });
});
