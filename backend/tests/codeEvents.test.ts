// SC6: GET /api/code/sessions/{id}/events, the session record. Paged, oldest first, and only for the owner.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { recordCodingEvent } from "@/lib/codingEvents";
import { createCodingSession } from "@/lib/codingSessions";
import { TestClient } from "./client";
import { startRig, input } from "./codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: PersonRow;
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
});
afterEach(() => rig.restore());

type Reply = { events: { id: string; kind: string; detail: { path?: string } }[] };
const get = async (path: string) => (await (await client.get(path)).json()) as Reply;

test("the newest page comes oldest first and `after` continues it", async () => {
  const session = createCodingSession(actor, input({}));
  for (const n of [1, 2, 3]) recordCodingEvent({ sessionId: session.id, personId: actor.id, kind: "file_write", detail: { path: `f${n}.txt` } });
  const url = `/api/code/sessions/${session.id}/events`;
  const newest = await get(`${url}?limit=2`);
  expect(newest.events.map((e) => e.detail.path)).toEqual(["f2.txt", "f3.txt"]);
  const all = await get(url);
  const rest = await get(`${url}?after=${all.events[0]!.id}&limit=1`);
  expect(rest.events.map((e) => e.detail.path)).toEqual(["f2.txt"]);
});

test("a session that is not yours is not found", async () => {
  expect((await client.get("/api/code/sessions/csess-nothing1/events")).status).toBe(404);
});
