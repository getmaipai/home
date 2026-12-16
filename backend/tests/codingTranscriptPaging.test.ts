// W2-E: a long Code session opens on its last 50 messages. The transcript route grows an `after=` cursor for polling and a
// `page?before=&limit=` route for walking back; both stay owner-scoped like the rest of the session's routes. Written first; fails until the pieces exist.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { TestClient } from "./client";
import { ENV, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
beforeEach(async () => {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});
afterEach(() => rig.restore());

const body = { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV };
const make = async () => (await (await client.post("/api/code/sessions", body)).json()) as { id: string };
/** Seed `count` messages into a session, oldest first, each with one text part naming its seq. */
function seed(sessionId: string, personId: string, count: number) {
  const ids: string[] = [];
  for (let i = 1; i <= count; i++) {
    const r = appendCodingMessage({ sessionId, personId, role: i % 2 === 1 ? "user" : "agent", parts: [{ type: "text", text: `msg-${i}` }] });
    ids.push(r.id);
  }
  return ids;
}
type Wire = { id: string; seq: number; role: string; parts: { type: string; text?: string }[] };
const seqs = (rows: Wire[]) => rows.map((m) => m.seq);

describe("W2-E: transcript paging", () => {
  test("after= returns only the newer messages", async () => {
    const s = await make();
    seed(s.id, actor.id, 10);
    const all = (await (await client.get(`/api/code/sessions/${s.id}/messages`)).json()) as Wire[];
    expect(seqs(all)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const newer = (await (await client.get(`/api/code/sessions/${s.id}/messages?after=7`)).json()) as Wire[];
    expect(seqs(newer)).toEqual([8, 9, 10]);
    // An empty tail is an empty list, not an error.
    const none = (await (await client.get(`/api/code/sessions/${s.id}/messages?after=10`)).json()) as Wire[];
    expect(none).toEqual([]);
  });

  test("page?before= returns at most limit older messages in order, has_earlier true then false", async () => {
    const s = await make();
    seed(s.id, actor.id, 12);
    // Open on the last five: the newest window, oldest first inside it.
    const first = (await (await client.get(`/api/code/sessions/${s.id}/messages/page?limit=5`)).json()) as { messages: Wire[]; has_earlier: boolean };
    expect(seqs(first.messages)).toEqual([8, 9, 10, 11, 12]);
    expect(first.has_earlier).toBe(true);
    // Walk back: the five immediately before seq 8.
    const second = (await (await client.get(`/api/code/sessions/${s.id}/messages/page?before=8&limit=5`)).json()) as { messages: Wire[]; has_earlier: boolean };
    expect(seqs(second.messages)).toEqual([3, 4, 5, 6, 7]);
    expect(second.has_earlier).toBe(true);
    // The last page reaches the beginning, so there is nothing earlier.
    const third = (await (await client.get(`/api/code/sessions/${s.id}/messages/page?before=3&limit=5`)).json()) as { messages: Wire[]; has_earlier: boolean };
    expect(seqs(third.messages)).toEqual([1, 2]);
    expect(third.has_earlier).toBe(false);
  });

  test("a bad limit is a 400", async () => {
    const s = await make();
    seed(s.id, actor.id, 3);
    expect((await client.get(`/api/code/sessions/${s.id}/messages/page?limit=0`)).status).toBe(400);
    expect((await client.get(`/api/code/sessions/${s.id}/messages/page?limit=101`)).status).toBe(400);
  });

  test("another person gets a 404, never the owner's transcript", async () => {
    const s = await make();
    seed(s.id, actor.id, 4);
    const marlow = (await (await client.post("/api/people", { displayName: "Marlow", role: "adult", secret: "correcthorse" })).json()) as { id: string };
    const other = new TestClient();
    expect((await other.post("/api/auth/verify-secret", { personId: marlow.id, secret: "correcthorse" })).status).toBe(200);
    const base = `/api/code/sessions/${s.id}`;
    expect((await other.get(`${base}/messages`)).status).toBe(404);
    expect((await other.get(`${base}/messages?after=2`)).status).toBe(404);
    expect((await other.get(`${base}/messages/page?limit=5`)).status).toBe(404);
  });
});