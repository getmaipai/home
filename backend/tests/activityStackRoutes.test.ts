// ACTIVITY-HOME-01: /api/stack/activity/*, the forwarder for the Stack's Activity screen. The Stack is a scripted fetch.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const ACTIVITY = { sampled_at: "2026-12-01T19:05:00.000Z", health: "ok", running: [], queued: [], recent: [], engines: [], computer: { memory: { total_bytes: 1, free_bytes: 1, budget_bytes: 1, pressure: "normal" }, hottest_c: null }, needs_attention: 0 };
let calls: Array<{ method: string; path: string; view: string | null }> = [];
beforeEach(() => {
  resetDb(); calls = [];
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? "GET", path: url.pathname, view: new Headers(init?.headers).get("x-maipai-view") });
    if (url.pathname === "/healthz") return Response.json({ ok: true, version: "v0.3.6" });
    if (url.pathname.endsWith("/pause")) return Response.json({ error: "Only model downloads can be paused. Use Stop instead.", code: "not_pausable" }, { status: 409 });
    if (url.pathname.startsWith("/stack/v1/jobs/")) return Response.json({ job: { id: "job-1" } });
    return Response.json(ACTIVITY);
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); });

async function admin() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const BASE = "/api/stack/activity";
const asked = () => calls.filter((call) => call.path !== "/healthz").map((call) => `${call.method} ${call.path}`);

describe("Stack activity forwarder", () => {
  test("signed out is 401, a plain adult is 403, and nothing reaches the Stack", async () => {
    const { client, actor } = await admin();
    expect((await new TestClient().get(BASE)).status).toBe(401);
    db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    expect((await client.get(BASE)).status).toBe(403);
    expect(asked()).toHaveLength(0);
  });

  test("an admin reads the activity, with no full-view header so an adult job stays redacted", async () => {
    const { client } = await admin();
    const answer = await client.get(BASE);
    expect(answer.status).toBe(200);
    expect(((await answer.json()) as { health: string }).health).toBe("ok");
    expect(asked()).toEqual(["GET /stack/v1/activity"]);
    expect(calls.every((call) => call.view === null)).toBe(true);
  });

  test("stop goes to the job route, and the Stack's own refusal for a pause comes back whole", async () => {
    const { client } = await admin();
    expect((await client.delete(`${BASE}/jobs/job-1`)).status).toBe(200);
    const pause = await client.post(`${BASE}/jobs/job-1/pause`, {});
    expect(pause.status).toBe(409);
    expect(((await pause.json()) as { error: string }).error).toBe("Only model downloads can be paused. Use Stop instead.");
    expect(asked()).toEqual(["DELETE /stack/v1/jobs/job-1", "POST /stack/v1/jobs/job-1/pause"]);
  });

  test("any other path or method is refused before the Stack is asked", async () => {
    const { client } = await admin();
    expect((await client.post(BASE, {})).status).toBe(404);
    expect((await client.get(`${BASE}/jobs/job-1`)).status).toBe(404);
    expect((await client.post(`${BASE}/jobs/job-1/restart`, {})).status).toBe(404);
    expect((await client.post(`${BASE}/jobs/../health/x/fix`, {})).status).toBe(404);
    expect((await client.delete(`${BASE}/jobs/job-1/pause`)).status).toBe(404);
    expect(asked()).toHaveLength(0);
  });
});
