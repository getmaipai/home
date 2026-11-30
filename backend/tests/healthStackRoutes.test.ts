// NEEDS-ATTENTION-HOME-01: /api/stack/health/*, the forwarder for the Stack's needs-attention list. The Stack is a scripted fetch.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { readStackGeneral } from "@/lib/stackGeneral";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const ITEMS = [
  { code: "care.alert.gpu-temp", severity: "critical", title: "Graphics card overheating", text: "93 C", cause: "Fan.", since: "2026-11-30T09:00:00.000Z" },
  { code: "settings-restart.needed", severity: "warning", title: "Restart", text: "x", cause: "y", since: "2026-11-30T09:30:00.000Z" },
  { code: "os-updates.available", severity: "info", title: "Updates", text: "7", cause: "z", since: "2026-11-29T09:00:00.000Z", snoozable: true },
];
let calls: Array<{ method: string; path: string }> = [];
beforeEach(() => {
  resetDb(); calls = [];
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? "GET", path: url.pathname });
    if (url.pathname === "/healthz") return Response.json({ ok: true, version: "v0.3.1" });
    if (url.pathname.endsWith("/snooze")) return Response.json({ error: "That item cannot be hidden.", code: "not_snoozable" }, { status: 404 });
    if (url.pathname.endsWith("/fix")) return Response.json({ ok: true, result: "Done." });
    return Response.json({ health: ITEMS });
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); });

async function admin() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, actor: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const BASE = "/api/stack/health";

describe("Stack health forwarder", () => {
  test("signed out is 401, a plain adult is 403, and nothing reaches the Stack", async () => {
    const { client, actor } = await admin();
    expect((await new TestClient().get(BASE)).status).toBe(401);
    db.update(people).set({ role: "adult" }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
    expect((await client.get(BASE)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  test("an admin reads the list, runs a fix and gets the Stack's own refusal for a snooze", async () => {
    const { client } = await admin();
    const list = await client.get(BASE);
    expect(list.status).toBe(200);
    expect(((await list.json()) as { health: unknown[] }).health).toHaveLength(3);
    expect((await client.post(`${BASE}/settings-restart.needed/fix`, {})).status).toBe(200);
    const snooze = await client.post(`${BASE}/care.alert.gpu-temp/snooze`, {});
    expect(snooze.status).toBe(404);
    expect(((await snooze.json()) as { error: string }).error).toBe("That item cannot be hidden.");
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(["GET /stack/v1/health", "POST /stack/v1/health/settings-restart.needed/fix", "POST /stack/v1/health/care.alert.gpu-temp/snooze"]);
  });

  test("any other path or method is refused before the Stack is asked", async () => {
    const { client } = await admin();
    expect((await client.post(`${BASE}/care.alert.gpu-temp/delete`, {})).status).toBe(404);
    expect((await client.post(BASE, {})).status).toBe(404);
    expect((await client.get(`${BASE}/care.alert.gpu-temp/fix`)).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  test("General counts what needs a person, the critical ones, and the good-to-know ones apart", async () => {
    expect(await readStackGeneral()).toMatchObject({ reachable: true, problems: 2, critical: 1, info: 1 });
  });
});
