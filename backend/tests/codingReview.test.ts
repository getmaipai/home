// W2-I: "review when you can". The agent asks for a look with the request_review tool and carries on: the event becomes a `review` part, the turn keeps running, the
// listed session counts the undone reviews, Reviewed clears one, and a reply goes out as the next message through the existing send path.
import { afterEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { getCodingSession } from "@/lib/codingSessions";
import { turnFinished } from "@/lib/codingTurns";
import { mapOpenCodeEvent, OPENCODE_TOOL_DIR, REQUEST_REVIEW_TOOL } from "@/lib/codingOpencode";
import { listCodingMessages } from "@/lib/codingTranscript";
import type { CodingHost } from "@/lib/codingBridge";
import { TestClient } from "./client";
import { ENV, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let actor: { id: string };
async function fresh(script?: (host: CodingHost) => Promise<void>) {
  rig = startRig(script ? { script } : {}); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
afterEach(() => rig?.restore());

const body = { title: "Fix it", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: ENV };
const make = async () => (await (await client.post("/api/code/sessions", body)).json()) as { id: string };
const review = (host: CodingHost) => host.emit({ kind: "review", summary: "The refactor is half done." });
type ReviewPart = Extract<ReturnType<typeof listCodingMessages>[number]["parts"][number], { type: "review" }>;
const reviewsOf = (personId: string, sessionId: string): ReviewPart[] =>
  listCodingMessages(personId, sessionId).flatMap((m) => m.parts).filter((p) => p.type === "review") as ReviewPart[];
const listed = async () => ((await (await client.get("/api/code/sessions")).json()) as { id: string; reviews_waiting: number }[]);

describe("the agent asks for a look and keeps working", () => {
  test("a review event stores a review part and the turn keeps running", async () => {
    await fresh(async (host) => { host.emit({ kind: "text", text: "Halfway there." }); review(host); });
    const s = await make();
    const sent = await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json() as { turn_id: string };
    await settled();
    // The agent is still held inside its run: nothing stopped the turn for the review.
    expect(rig.agent.running).toBe(1);
    expect(getCodingSession(actor, s.id)!.state).toBe("working");
    const parts = reviewsOf(actor.id, s.id);
    expect(parts).toHaveLength(1);
    expect(parts[0]!.summary).toBe("The refactor is half done.");
    expect(parts[0]!.request_id).toMatch(/^creq-/);
    expect(parts[0]!.done).toBeUndefined();
    rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    // A review never holds the session, so the turn ends the way any other turn does.
    expect(getCodingSession(actor, s.id)!.state).toBe("idle");
  });
  test("the listed session counts the reviews nobody has marked reviewed", async () => {
    await fresh(async (host) => { review(host); });
    const s = await make();
    await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json();
    await settled();
    expect((await listed()).find((row) => row.id === s.id)!.reviews_waiting).toBe(1);
    expect(getCodingSession(actor, s.id)!.reviews_waiting).toBe(1);
  });
  test("Reviewed marks it done and the count drops to none", async () => {
    await fresh(async (host) => { review(host); });
    const s = await make();
    const sent = await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json() as { turn_id: string };
    await settled();
    const rid = reviewsOf(actor.id, s.id)[0]!.request_id;
    rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    const res = await client.post(`/api/code/sessions/${s.id}/reviews/${rid}`, {});
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ done: true });
    expect(reviewsOf(actor.id, s.id)[0]!.done).toBe(true);
    expect((await listed()).find((row) => row.id === s.id)!.reviews_waiting).toBe(0);
  });
  test("Reviewed while the turn still runs survives the turn's next write", async () => {
    let host!: CodingHost;
    await fresh(async (h) => { host = h; review(h); });
    const s = await make();
    const sent = await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json() as { turn_id: string };
    await settled();
    const rid = reviewsOf(actor.id, s.id)[0]!.request_id;
    expect((await client.post(`/api/code/sessions/${s.id}/reviews/${rid}`, {})).status).toBe(202);
    host.emit({ kind: "text", text: "More work." });
    await settled();
    expect(reviewsOf(actor.id, s.id)[0]!.done).toBe(true);
    rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
  });
  test("a reply is sent as the next message", async () => {
    await fresh(async (host) => { review(host); });
    const s = await make();
    const sent = await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json() as { turn_id: string };
    await settled();
    const rid = reviewsOf(actor.id, s.id)[0]!.request_id;
    rig.agent.finishAll(); await turnFinished(sent.turn_id); await settled();
    const res = await client.post(`/api/code/sessions/${s.id}/reviews/${rid}`, { reply: "Keep going, it reads well." });
    expect(res.status).toBe(202);
    await settled();
    expect(reviewsOf(actor.id, s.id)[0]!.done).toBe(true);
    expect(rig.agent.calls.at(-1)?.message).toBe("Keep going, it reads well.");
    const user = listCodingMessages(actor.id, s.id).filter((m) => m.role === "user").at(-1);
    expect(user?.parts).toEqual([{ type: "text", text: "Keep going, it reads well." }]);
  });
  test("another person cannot mark it", async () => {
    await fresh(async (host) => { review(host); });
    const s = await make();
    await (await client.post(`/api/code/sessions/${s.id}/messages`, { text: "go" })).json();
    await settled();
    const rid = reviewsOf(actor.id, s.id)[0]!.request_id;
    const created = await client.post("/api/people", { displayName: "Nova", role: "adult", secret: "whatever123" });
    expect(created.status).toBe(201);
    const nova = new TestClient();
    await nova.post("/api/auth/verify-secret", { personId: ((await created.json()) as { id: string }).id, secret: "whatever123" });
    const res = await nova.post(`/api/code/sessions/${s.id}/reviews/${rid}`, {});
    expect(res.status).toBe(404);
  });
});

test("a request_review event carries its summary", () => {
  const events = mapOpenCodeEvent({ type: "tool_use", part: { tool: "request_review", state: { status: "completed", input: { summary: "The migration is written." } } } }).events;
  expect(events).toEqual([{ kind: "review", summary: "The migration is written." }]);
});

test("the review tool is written outside the project and answers at once", () => {
  expect(OPENCODE_TOOL_DIR.startsWith("/workspace")).toBe(false);
  expect(REQUEST_REVIEW_TOOL).toContain("Noted. Keep working.");
});