// CODE-08 step 5b: GET /api/code/sessions/:id/messages/page may read the chat copy (conversation_turn_parts) behind the same household flag as step 5a.
// The response is byte for byte the old page reader's with the flag off, on and equal, and on with any doubt. The cost class stays the old one: a page is a
// bounded read (at most `limit` rows plus one probe), never the whole transcript.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as transcript from "@/lib/codingTranscript";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingMessages, conversationTurnParts, people, sessions } from "@/db/schema";
import { createCodingSession, updateSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetPartsReadCountsForTests, __setPartsReadFaultForTests, codingReadFromPartsCounts, readCodingMessagePageFromParts } from "@/lib/codingReadFromParts";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { setHouseholdSettingValue } from "@/lib/settings";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import { input, owner, person, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

const app = new OpenAPIHono(); app.route("/api/code/sessions", codingSessionsRoutes);
let rig: ReturnType<typeof startRig>;
let signIns = 0;
beforeEach(() => { rig = startRig(); __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(true); setHouseholdSettingValue("coding.read_from_parts", false); });
afterEach(() => { __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
function cookieFor(actor: PersonRow): string {
  const token = `token-${actor.id}-${++signIns}`;
  db.insert(sessions).values({ id: `auth-${actor.id}-${signIns}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }).run();
  return `session=${token}`;
}
async function page(actor: PersonRow, sessionId: string, query = ""): Promise<{ status: number; body: string }> {
  const res = await app.request(`http://localhost/api/code/sessions/${sessionId}/messages/page${query}`, { headers: { cookie: cookieFor(actor) } });
  return { status: res.status, body: await res.text() };
}
const flag = (on: boolean) => setHouseholdSettingValue("coding.read_from_parts", on);

/** A session with `n` copied messages (alternating user and agent, one tool part with output on the agent ones). */
function seeded(n = 12, actor = owner()) {
  const session = createCodingSession(actor, input());
  // A working session builds its wire without the failure-line reader (step 6b), so these counts stay the messages reader's alone.
  updateSession(session.id, { state: "working" });
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("m1")] });
  importCodingTranscript(actor, session.id); // gives the turn a row to hang the copies from
  for (let i = 2; i <= n; i++) appendCodingMessage({ sessionId: session.id, personId: actor.id, role: i % 2 ? "user" : "agent", parts: i % 2 ? [text(`m${i}`)] : [text(`m${i}`), { type: "tool", tool: "command", status: "done", summary: "ran", exit_code: 0, output: `out ${i}\n` }] });
  for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, session.id)).all()) writeThroughCodingMessage(m.id);
  __resetPartsReadCountsForTests(); // creating the session built a wire; these counts are the messages reader's alone
  return { actor, session };
}
const partRows = (sessionId: string) => db.select().from(conversationTurnParts).all().filter((r) => db.select().from(codingMessages).where(eq(codingMessages.id, r.messageId)).get()?.sessionId === sessionId).sort((a, b) => a.seq - b.seq);
const seqs = (body: string) => (JSON.parse(body).messages as { seq: number }[]).map((m) => m.seq);

describe("the same page bytes either way", () => {
  test("flag off, flag on and equal: newest window, a before page, the last page and an empty page are identical, and the copy was really used", async () => {
    const { actor, session } = seeded(12);
    const queries = ["", "?limit=5", "?limit=5&before=8", "?limit=5&before=4", "?limit=50&before=1", "?limit=1&before=13", "?limit=100"];
    const off: Record<string, { status: number; body: string }> = {};
    for (const q of queries) off[q] = await page(actor, session.id, q);
    expect(seqs(off["?limit=5"]!.body)).toEqual([8, 9, 10, 11, 12]);
    expect(JSON.parse(off["?limit=5"]!.body).has_earlier).toBe(true);
    expect(JSON.parse(off["?limit=5&before=4"]!.body).has_earlier).toBe(false);
    expect(JSON.parse(off["?limit=50&before=1"]!.body)).toEqual({ messages: [], has_earlier: false });
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, flagOff: queries.length });
    flag(true);
    for (const q of queries) expect(await page(actor, session.id, q)).toEqual(off[q]!);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: queries.length, gate: 0, notEqual: 0, incomplete: 0, failed: 0 });
  });
  test("a copied window that differs falls back to the old page reader and is counted: same bytes", async () => {
    const { actor, session } = seeded(12);
    const off = await page(actor, session.id, "?limit=5");
    const row = partRows(session.id).find((r) => r.seq === 10)!;
    db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, row.id)).run();
    flag(true);
    const on = await page(actor, session.id, "?limit=5");
    expect(on).toEqual(off);
    expect(on.body).not.toContain("tampered");
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1, incomplete: 0 });
  });
  test("a moved or reordered copy row in the window is not equal either", async () => {
    const { actor, session } = seeded(12);
    const off = await page(actor, session.id, "?limit=5");
    db.update(conversationTurnParts).set({ seq: 99 }).where(eq(conversationTurnParts.id, partRows(session.id).find((r) => r.seq === 9)!.id)).run();
    flag(true);
    expect(await page(actor, session.id, "?limit=5")).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1 });
  });
  test("a copy that disagrees on has_earlier is not equal: same bytes from the old reader", async () => {
    const { actor, session } = seeded(12);
    const off = await page(actor, session.id, "?limit=5");
    expect(JSON.parse(off.body).has_earlier).toBe(true);
    // the window itself is whole, but the copy lost every row below it: the copy would say nothing is earlier, the source says there is
    for (const r of partRows(session.id).filter((x) => x.seq < 8)) db.delete(conversationTurnParts).where(eq(conversationTurnParts.id, r.id)).run();
    flag(true);
    expect(await page(actor, session.id, "?limit=5")).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1, incomplete: 0 });
  });
  test("a message the copy skipped as too large, inside the window, falls back counted incomplete: same bytes", async () => {
    const { actor, session } = seeded(6);
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "tool", tool: "command", status: "done", summary: "big", output: "x".repeat(4 * 1024 * 1024 + 10) }] });
    const off = await page(actor, session.id, "?limit=3");
    flag(true);
    expect(await page(actor, session.id, "?limit=3")).toEqual(off);
    expect(seqs(off.body)).toEqual([5, 6, 7]);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, incomplete: 1, notEqual: 0 });
  });
  test("a message with no turn row to hang from (unplaced) falls back, counted incomplete: same bytes", async () => {
    const actor = owner();
    const session = createCodingSession(actor, input()); updateSession(session.id, { state: "working" }); ensureWorkspaceConversation(actor, session.id);
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("before any import")] });
    const off = await page(actor, session.id);
    flag(true);
    expect(await page(actor, session.id)).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, incomplete: 1 });
  });
  test("a copy row that hangs from another conversation is not used", async () => {
    const { actor, session } = seeded(8);
    const off = await page(actor, session.id, "?limit=3");
    const other = createCodingSession(actor, input()); ensureWorkspaceConversation(actor, other.id);
    appendCodingMessage({ sessionId: other.id, personId: actor.id, role: "user", parts: [text("elsewhere")] }); importCodingTranscript(actor, other.id);
    db.update(conversationTurnParts).set({ turnId: `coding:${other.id}:1` }).where(eq(conversationTurnParts.id, partRows(session.id).find((r) => r.seq === 8)!.id)).run();
    flag(true);
    expect(await page(actor, session.id, "?limit=3")).toEqual(off);
    expect(codingReadFromPartsCounts().served).toBe(0);
  });
  test("a parts read that throws falls back, counted failed: same bytes", async () => {
    const { actor, session } = seeded(8);
    const off = await page(actor, session.id, "?limit=3");
    flag(true);
    __setPartsReadFaultForTests(() => { throw new Error("disk full"); });
    expect(await page(actor, session.id, "?limit=3")).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, failed: 1 });
  });
  test("an empty session answers the same empty page in every mode", async () => {
    const actor = owner(); const session = createCodingSession(actor, input()); ensureWorkspaceConversation(actor, session.id);
    const off = await page(actor, session.id); flag(true);
    expect(await page(actor, session.id)).toEqual(off);
    expect(off.body).toBe('{"messages":[],"has_earlier":false}');
  });
});

describe("a page keeps the old bounded cost", () => {
  const spies = () => ({ page: spyOn(transcript, "pageCodingMessages"), full: spyOn(transcript, "listCodingMessages"), tail: spyOn(transcript, "listCodingMessagesAfter") });
  const done = (s: ReturnType<typeof spies>) => { s.page.mockRestore(); s.full.mockRestore(); s.tail.mockRestore(); };
  test("flag off: the old page reader is called exactly as before (same arguments, once) and the full transcript is never loaded", () => {
    const { actor, session } = seeded(12);
    const s = spies();
    const got = readCodingMessagePageFromParts(session.id, actor, 8, 3);
    expect(s.page).toHaveBeenCalledTimes(1);
    expect(s.page).toHaveBeenCalledWith(actor.id, session.id, 8, 3);
    expect(s.full).not.toHaveBeenCalled(); expect(s.tail).not.toHaveBeenCalled();
    done(s);
    expect(got.messages.map((m) => m.seq)).toEqual([5, 6, 7]);
    expect(codingReadFromPartsCounts()).toMatchObject({ flagOff: 1, served: 0 });
  });
  test("flag off, no before: the old page reader gets before undefined and the same limit", () => {
    const { actor, session } = seeded(12);
    const s = spies();
    readCodingMessagePageFromParts(session.id, actor, undefined, 50);
    expect(s.page).toHaveBeenCalledWith(actor.id, session.id, undefined, 50);
    expect(s.full).not.toHaveBeenCalled();
    done(s);
  });
  test("flag on and equal: served from the copy with no full transcript load and no old page call; a tampered row OUTSIDE the window does not matter", async () => {
    const { actor, session } = seeded(40);
    const off = await page(actor, session.id, "?limit=5");
    db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, partRows(session.id).find((r) => r.seq === 2)!.id)).run();
    flag(true);
    const s = spies();
    const got = readCodingMessagePageFromParts(session.id, actor, undefined, 5);
    expect(s.full).not.toHaveBeenCalled(); expect(s.tail).not.toHaveBeenCalled(); expect(s.page).not.toHaveBeenCalled();
    done(s);
    expect(JSON.stringify(got)).toBe(off.body);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, notEqual: 0 });
  });
  test("flag on and a copy that differs: falls back to the old page reader once with the same arguments, never the full list", async () => {
    const { actor, session } = seeded(12);
    const off = await page(actor, session.id, "?limit=3&before=8");
    db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, partRows(session.id).find((r) => r.seq === 6)!.id)).run();
    flag(true);
    const s = spies();
    const got = readCodingMessagePageFromParts(session.id, actor, 8, 3);
    expect(s.page).toHaveBeenCalledTimes(1); expect(s.page).toHaveBeenCalledWith(actor.id, session.id, 8, 3);
    expect(s.full).not.toHaveBeenCalled();
    done(s);
    expect(JSON.stringify(got)).toBe(off.body);
  });
});

describe("the gate is the one used for the list (owner only, adult only, not shared)", () => {
  test("a demoted owner, an admin and another adult get the same refusals with the flag on, and the copy is never read for them", async () => {
    const { actor, session } = seeded(8);
    const admin = person("admin" as never); const stranger = person("adult");
    const before = { admin: await page(admin, session.id), stranger: await page(stranger, session.id) };
    db.update(people).set({ role: "child" }).where(eq(people.id, actor.id)).run();
    const child = db.select().from(people).where(eq(people.id, actor.id)).get()! as PersonRow;
    const beforeChild = await page(child, session.id);
    flag(true); __resetPartsReadCountsForTests();
    expect(await page(child, session.id)).toEqual(beforeChild);
    expect(await page(admin, session.id)).toEqual(before.admin);
    expect(await page(stranger, session.id)).toEqual(before.stranger);
    expect(before.admin.status).toBe(404); expect(before.stranger.status).toBe(404);
    expect(codingReadFromPartsCounts().served).toBe(0);
  });
  test("called directly, an admin, another adult and a demoted owner never get the copy", () => {
    const { actor, session } = seeded(6);
    flag(true);
    expect(readCodingMessagePageFromParts(session.id, person("admin" as never), undefined, 50)).toEqual({ messages: [], has_earlier: false });
    expect(readCodingMessagePageFromParts(session.id, person("adult"), undefined, 50)).toEqual({ messages: [], has_earlier: false });
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 2 });
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run();
    const teen = db.select().from(people).where(eq(people.id, actor.id)).get()! as PersonRow;
    expect(readCodingMessagePageFromParts(session.id, teen, undefined, 50).messages.length).toBe(6);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 3 });
  });
  test("a session with no chat of its own is read from the old reader", () => {
    const actor = owner(); const session = createCodingSession(actor, input());
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("no chat")] });
    flag(true);
    expect(readCodingMessagePageFromParts(session.id, actor, undefined, 50).messages.length).toBe(1);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 1 });
  });
  test("the owner at adult band is served the copy", () => {
    const { actor, session } = seeded(6);
    flag(true);
    expect(readCodingMessagePageFromParts(session.id, actor, undefined, 50).messages.length).toBe(6);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, gate: 0 });
  });
});
