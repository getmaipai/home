// CODE-08 step 5a: the transcript GET route may read the chat copy (conversation_turn_parts) behind the household flag coding.read_from_parts.
// The response must be byte for byte the old reader's, flag off, flag on with an equal copy, and flag on with any doubt (which falls back and is counted).
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as transcript from "@/lib/codingTranscript";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingMessages, conversationTurnParts, conversations, people, sessions } from "@/db/schema";
import { createCodingSession, updateSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetPartsReadCountsForTests, __setPartsReadFaultForTests, codingReadFromPartsCounts, readCodingMessagesFromParts } from "@/lib/codingReadFromParts";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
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
async function get(actor: PersonRow, sessionId: string, query = ""): Promise<{ status: number; body: string }> {
  const res = await app.request(`http://localhost/api/code/sessions/${sessionId}/messages${query}`, { headers: { cookie: cookieFor(actor) } });
  return { status: res.status, body: await res.text() };
}
const flag = (on: boolean) => setHouseholdSettingValue("coding.read_from_parts", on);

/** A session with a chat, a copied transcript, streaming edits, an approval that was replaced and an answered question. */
function seeded(actor = owner()) {
  const session = createCodingSession(actor, input());
  // A working session builds its wire without the failure-line reader (step 6b), so these counts stay the messages reader's alone.
  updateSession(session.id, { state: "working" });
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("fix the bug")] });
  importCodingTranscript(actor, session.id); // gives the turn a row to hang the copies from
  const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("Wor")] });
  replaceCodingMessageParts(actor.id, a.id, [text("Working")]);
  replaceCodingMessageParts(actor.id, a.id, [text("Working on it."), { type: "tool", tool: "command", status: "done", summary: "ran tests", exit_code: 0, output: "ok\n" }, { type: "approval", request_id: "r1", effect: "run", status: "pending", detail: "bun test" }]);
  replaceCodingMessageParts(actor.id, a.id, [text("Working on it."), { type: "tool", tool: "command", status: "done", summary: "ran tests", exit_code: 0, output: "ok\n" }, { type: "approval", request_id: "r1", effect: "run", status: "allowed", detail: "bun test" }]);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("thanks, one more")] });
  importCodingTranscript(actor, session.id);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "question", request_id: "q1", question: "Which file?", options: ["a.ts", "b.ts"], suggested: 1 }] });
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "system", parts: [{ type: "usage", input: 10, output: 5 }] });
  // The hub job's backfill: a message written before its turn had a row is copied now (idempotent, the same write the append does).
  for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, session.id)).all()) writeThroughCodingMessage(m.id);
  __resetPartsReadCountsForTests(); // creating the session built a wire; these counts are the messages reader's alone
  return { actor, session };
}
const partRows = (sessionId: string) => db.select().from(conversationTurnParts).all().filter((r) => db.select().from(codingMessages).where(eq(codingMessages.id, r.messageId)).get()?.sessionId === sessionId);

describe("the setting", () => {
  test("coding.read_from_parts is a household boolean, off by default, with a one sentence description, and only an owner or admin may change it", () => {
    const key = getRegistryKey("coding.read_from_parts")!;
    expect(key).toMatchObject({ scope: "household", selector: "boolean", default: false });
    expect((key.help ?? "").length).toBeGreaterThan(20);
    expect(key.help).not.toContain(". ");
    expect(setValue(person("adult"), "household", "coding.read_from_parts", true).ok).toBe(false);
    expect(setValue(person("teen"), "household", "coding.read_from_parts", true).ok).toBe(false);
    expect(setValue(person("admin" as never), "household", "coding.read_from_parts", true).ok).toBe(true);
  });
});

describe("the same response either way", () => {
  test("flag off, flag on with an equal copy: the list and the after cursor are identical, and the copy was really used", async () => {
    const { actor, session } = seeded();
    expect(partRows(session.id).length).toBe(5);
    const off = await get(actor, session.id); const offAfter = await get(actor, session.id, "?after=2");
    expect(off.status).toBe(200);
    expect(JSON.parse(off.body).length).toBe(5);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, flagOff: 2 });
    flag(true);
    const on = await get(actor, session.id); const onAfter = await get(actor, session.id, "?after=2");
    expect(on).toEqual(off);
    expect(onAfter).toEqual(offAfter);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, polled: 1, gate: 0, notEqual: 0, incomplete: 0, failed: 0 });
    expect(JSON.parse(on.body).map((m: { seq: number }) => m.seq)).toEqual([1, 2, 3, 4, 5]);
  });
  test("a copy that differs falls back to the old reader and is counted: same response", async () => {
    const { actor, session } = seeded();
    const off = await get(actor, session.id);
    const row = partRows(session.id).find((r) => r.role === "agent")!;
    db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, row.id)).run();
    flag(true);
    const on = await get(actor, session.id);
    expect(on).toEqual(off);
    expect(on.body).not.toContain("tampered");
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1, incomplete: 0 });
  });
  test("an extra or reordered copy row is not equal either", async () => {
    const { actor, session } = seeded();
    const off = await get(actor, session.id);
    const rows = partRows(session.id);
    db.update(conversationTurnParts).set({ seq: 99 }).where(eq(conversationTurnParts.id, rows[0]!.id)).run();
    flag(true);
    expect(await get(actor, session.id)).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1 });
  });
  test("a message the copy skipped as too large falls back, counted incomplete: same response", async () => {
    const { actor, session } = seeded();
    const big = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "tool", tool: "command", status: "done", summary: "big", output: "x".repeat(4 * 1024 * 1024 + 10) }] });
    expect(partRows(session.id).some((r) => r.messageId === big.id)).toBe(false);
    const off = await get(actor, session.id);
    flag(true);
    const on = await get(actor, session.id);
    expect(on).toEqual(off);
    expect(JSON.parse(on.body).length).toBe(6);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, incomplete: 1, notEqual: 0 });
  });
  test("a message with no turn row to hang from (unplaced) falls back, counted incomplete: same response", async () => {
    const actor = owner();
    const session = createCodingSession(actor, input());
    updateSession(session.id, { state: "working" }); // an idle wire would add its own failure-line compare to these counts
    ensureWorkspaceConversation(actor, session.id);
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("before any import")] });
    expect(partRows(session.id)).toEqual([]);
    const off = await get(actor, session.id);
    flag(true);
    const on = await get(actor, session.id);
    expect(on).toEqual(off);
    expect(JSON.parse(on.body).length).toBe(1);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, incomplete: 1 });
  });
  test("a copy row that hangs from another conversation is not used", async () => {
    const { actor, session } = seeded();
    const off = await get(actor, session.id);
    const other = createCodingSession(actor, input()); ensureWorkspaceConversation(actor, other.id);
    appendCodingMessage({ sessionId: other.id, personId: actor.id, role: "user", parts: [text("elsewhere")] }); importCodingTranscript(actor, other.id);
    const turnId = `coding:${other.id}:1`; // the other session's turn row, made by the import
    const victim = partRows(session.id)[0]!;
    db.update(conversationTurnParts).set({ turnId }).where(eq(conversationTurnParts.id, victim.id)).run();
    flag(true);
    expect(await get(actor, session.id)).toEqual(off);
    expect(codingReadFromPartsCounts().served).toBe(0);
  });
  test("a parts read that throws falls back, counted failed: same response", async () => {
    const { actor, session } = seeded();
    const off = await get(actor, session.id);
    flag(true);
    __setPartsReadFaultForTests(() => { throw new Error("disk full"); });
    expect(await get(actor, session.id)).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, failed: 1 });
  });
  test("an empty session answers [] in every mode", async () => {
    const actor = owner(); const session = createCodingSession(actor, input()); ensureWorkspaceConversation(actor, session.id);
    const off = await get(actor, session.id); flag(true);
    expect(await get(actor, session.id)).toEqual(off);
    expect(off.body).toBe("[]");
  });
});

describe("the poll cursor keeps the old tail reader", () => {
  // The route's own session wire reads the transcript for its state line, so the spies watch the reader function itself, called as the route calls it.
  const spies = () => ({ tail: spyOn(transcript, "listCodingMessagesAfter"), full: spyOn(transcript, "listCodingMessages") });
  const done = (s: ReturnType<typeof spies>) => { s.tail.mockRestore(); s.full.mockRestore(); };
  test("flag off: after= calls the tail reader with the same arguments and never the full list; the route answers the tail", async () => {
    const { actor, session } = seeded();
    const s = spies();
    const got = readCodingMessagesFromParts(session.id, actor, 2);
    expect(s.tail).toHaveBeenCalledWith(actor.id, session.id, 2);
    expect(s.full).not.toHaveBeenCalled();
    expect(got.map((m) => m.seq)).toEqual([3, 4, 5]);
    done(s);
    expect(JSON.parse((await get(actor, session.id, "?after=2")).body).map((m: { seq: number }) => m.seq)).toEqual([3, 4, 5]);
  });
  test("flag on and a copy that differs (falling back): after= calls the tail reader only", async () => {
    const { actor, session } = seeded();
    const off = await get(actor, session.id, "?after=2");
    db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, partRows(session.id)[1]!.id)).run();
    flag(true);
    const s = spies();
    const got = readCodingMessagesFromParts(session.id, actor, 2);
    expect(s.tail).toHaveBeenCalledTimes(1); expect(s.tail).toHaveBeenCalledWith(actor.id, session.id, 2);
    expect(s.full).not.toHaveBeenCalled();
    done(s);
    expect(JSON.stringify(got)).toBe(off.body);
    expect(await get(actor, session.id, "?after=2")).toEqual(off);
  });
  test("flag on and equal: after= bytes equal the flag-off answer, from the tail reader", async () => {
    const { actor, session } = seeded();
    const off = await get(actor, session.id, "?after=3");
    flag(true);
    const s = spies();
    const got = readCodingMessagesFromParts(session.id, actor, 3);
    expect(s.tail).toHaveBeenCalledTimes(1); expect(s.full).not.toHaveBeenCalled();
    done(s);
    expect(JSON.stringify(got)).toBe(off.body);
    expect(await get(actor, session.id, "?after=3")).toEqual(off);
  });
});

describe("the gate is the one used for turns (owner only, adult only, not shared)", () => {
  test("a demoted owner and an admin get the same refusals as before with the flag on, and the copy is never read for them", async () => {
    const { actor, session } = seeded();
    const admin = person("admin" as never);
    const stranger = person("adult");
    const demoted = { ...actor };
    const before = { admin: await get(admin, session.id), stranger: await get(stranger, session.id) };
    db.update(people).set({ role: "child" }).where(eq(people.id, actor.id)).run();
    const child = db.select().from(people).where(eq(people.id, actor.id)).get()! as PersonRow;
    const beforeChild = await get(child, session.id);
    flag(true); __resetPartsReadCountsForTests();
    expect(await get(child, session.id)).toEqual(beforeChild);
    expect(await get(admin, session.id)).toEqual(before.admin);
    expect(await get(stranger, session.id)).toEqual(before.stranger);
    expect(before.admin.status).toBe(404); expect(before.stranger.status).toBe(404);
    expect(codingReadFromPartsCounts().served).toBe(0);
    void demoted;
  });
  test("called directly, a demoted owner, an admin and another adult never get the copy", () => {
    const { actor, session } = seeded();
    flag(true);
    const admin = person("admin" as never); const stranger = person("adult");
    expect(readCodingMessagesFromParts(session.id, admin)).toEqual([]);
    expect(readCodingMessagesFromParts(session.id, stranger)).toEqual([]);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 2 });
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run();
    const teen = db.select().from(people).where(eq(people.id, actor.id)).get()! as PersonRow;
    const fromOld = readCodingMessagesFromParts(session.id, teen);
    expect(fromOld.length).toBe(5);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 3 });
  });
  test("a session with no chat of its own (nothing to read the copy through) is read from the old reader", () => {
    const actor = owner(); const session = createCodingSession(actor, input());
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("no chat")] });
    flag(true);
    expect(readCodingMessagesFromParts(session.id, actor).length).toBe(1);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 1 });
  });
  test("the owner at adult band is served the copy", () => {
    const { actor, session } = seeded();
    flag(true);
    expect(readCodingMessagesFromParts(session.id, actor).length).toBe(5);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, gate: 0 });
  });
});
