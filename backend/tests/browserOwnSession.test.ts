// HOME-BROWSER-06 (plan slice 11): a non-admin adult opens and approves their OWN hosted-browser session, never another person's.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { __resetBrowserOwnersForTests, forgetBrowserSessionPerson, rememberBrowserSessionPerson } from "@/lib/stack/browserEvents";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const BASE = "/api/browser/stack/sessions";
const MINE = "agent-mine1234";
const THEIRS = "agent-other123";
let calls: string[] = [];

beforeEach(() => {
  resetDb(); calls = [];
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)); calls.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if ((init?.method ?? "GET") === "GET") return Response.json({ sessions: [{ id: MINE, state: "ready" }, { id: THEIRS, state: "ready" }] });
    return Response.json({ id: MINE, state: "ready" });
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); forgetBrowserSessionPerson(MINE); forgetBrowserSessionPerson(THEIRS); });

async function asRole(role: "adult" | "child") {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  db.update(people).set({ role }).where(eq(people.id, actor.id)).run(); invalidateSessionCacheForPerson(actor.id);
  rememberBrowserSessionPerson(MINE, actor.id); rememberBrowserSessionPerson(THEIRS, "someone-else");
  return client;
}

test("an adult approves, refuses and takes over their own session", async () => {
  const client = await asRole("adult");
  for (const tail of ["approve", "refuse", "resume"]) expect((await client.post(`${BASE}/${MINE}/${tail}`, {})).status).toBe(200);
  expect((await client.post(`${BASE}/${MINE}/handoff`, { reason: "I will do it." })).status).toBe(200);
  expect(calls).toHaveLength(4);
});

test("another person's session is 403 and never reaches the Stack", async () => {
  const client = await asRole("adult");
  for (const tail of ["approve", "refuse", "resume"]) expect((await client.post(`${BASE}/${THEIRS}/${tail}`, {})).status).toBe(403);
  expect((await client.post(`${BASE}/unknown-session1/approve`, {})).status).toBe(403);
  expect(calls).toHaveLength(0);
});

test("the list shows an adult only their own sessions", async () => {
  const client = await asRole("adult");
  const res = await client.get(BASE);
  expect(res.status).toBe(200);
  expect(((await res.json()) as { sessions: Array<{ id: string }> }).sessions.map((row) => row.id)).toEqual([MINE]);
});

test("a child is refused even for a session recorded as theirs", async () => {
  const client = await asRole("child");
  expect((await client.post(`${BASE}/${MINE}/approve`, {})).status).toBe(403);
  expect((await client.get(BASE)).status).toBe(403);
  expect(calls).toHaveLength(0);
});

test("ownership survives a Home restart (read back from the file)", async () => {
  const client = await asRole("adult");
  __resetBrowserOwnersForTests();
  expect((await client.post(`${BASE}/${MINE}/approve`, {})).status).toBe(200);
  expect((await client.post(`${BASE}/${THEIRS}/approve`, {})).status).toBe(403);
});
