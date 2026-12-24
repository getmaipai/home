// CODE-08 step 5c: the Code NDJSON stream may serve only its REPLAY (the stored messages at connect time, a stream that starts at after=0) from the chat copy
// behind coding.read_from_parts. The source is decided before the first byte and never switched; the live tail and every reconnect with a cursor stay on the old reader.
// The lines of the stream must be identical flag off, flag on with an equal copy, and flag on with any doubt.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as transcript from "@/lib/codingTranscript";
import * as settingsLib from "@/lib/settings";
import { createHash } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingMessages, conversationTurnParts, sessions } from "@/db/schema";
import { createCodingSession, updateSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetPartsReadCountsForTests, __setPartsReadFaultForTests, codingReadFromPartsCounts } from "@/lib/codingReadFromParts";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { setHouseholdSettingValue } from "@/lib/settings";
import { codingSessionsRoutes } from "@/routes/codingSessions";
import { input, owner, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

const app = new OpenAPIHono(); app.route("/api/code/sessions", codingSessionsRoutes);
let rig: ReturnType<typeof startRig>;
let signIns = 0;
beforeEach(() => { rig = startRig(); __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(true); setHouseholdSettingValue("coding.read_from_parts", false); });
afterEach(() => { __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
const flag = (on: boolean) => setHouseholdSettingValue("coding.read_from_parts", on);
function cookieFor(actor: PersonRow): string {
  const token = `token-${actor.id}-${++signIns}`;
  db.insert(sessions).values({ id: `auth-${actor.id}-${signIns}`, personId: actor.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: new Date().toISOString() }).run();
  return `session=${token}`;
}

/** A session with a chat, a copied transcript, streaming edits, a replaced approval and a question. Returns the agent message that gets edited live. */
function seeded(actor = owner()) {
  const session = createCodingSession(actor, input());
  updateSession(session.id, { state: "working" }); // an idle wire would add its own failure-line compare to the counts below
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("fix the bug")] });
  importCodingTranscript(actor, session.id);
  const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("Wor")] });
  replaceCodingMessageParts(actor.id, a.id, [text("Working")]);
  replaceCodingMessageParts(actor.id, a.id, [text("Working on it."), { type: "approval", request_id: "r1", effect: "run", status: "pending" } as CodingPart]);
  replaceCodingMessageParts(actor.id, a.id, [text("Working on it."), { type: "approval", request_id: "r1", effect: "run", status: "allowed" } as CodingPart]);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("thanks, one more")] });
  importCodingTranscript(actor, session.id);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "question", request_id: "q1", question: "Which file?", options: ["a.ts", "b.ts"], suggested: 1 }] });
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "system", parts: [{ type: "usage", input: 10, output: 5 }] });
  for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, session.id)).all()) writeThroughCodingMessage(m.id);
  __resetPartsReadCountsForTests();
  return { actor, session, editedId: a.id };
}

/** Opens the stream, reads `replayLines` lines, runs `between` (live changes), reads `liveLines` more, aborts. Returns every line and how many lines were read before `between`. */
async function capture(actor: PersonRow, sessionId: string, query: string, replayLines: number, between: () => void, liveLines: number, afterReplay?: () => void): Promise<string[]> {
  const ctl = new AbortController();
  const res = await app.request(`http://localhost/api/code/sessions/${sessionId}/stream${query}`, { headers: { cookie: cookieFor(actor) }, signal: ctl.signal });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader(); const dec = new TextDecoder();
  let buf = ""; const lines: string[] = [];
  const next = async (n: number) => { while (lines.length < n) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value); let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); } } };
  await next(replayLines);
  afterReplay?.();
  between();
  await next(replayLines + liveLines);
  ctl.abort(); await reader.cancel().catch(() => undefined);
  return lines;
}
const live = (actor: PersonRow, sessionId: string, editedId: string) => () => {
  appendCodingMessage({ sessionId, personId: actor.id, role: "user", parts: [text("appended between replay and live tail")] });
};
const liveEdit = (actor: PersonRow, editedId: string) => () => { replaceCodingMessageParts(actor.id, editedId, [text("Working on it."), { type: "approval", request_id: "r1", effect: "run", status: "denied" } as CodingPart]); };

async function threeModes(query: string, replayLines: number, mutate: (s: ReturnType<typeof seeded>) => void, liveLines: number) {
  const out: string[][] = [];
  for (const mode of ["off", "on", "notEqual"] as const) {
    rig.restore(); rig = startRig(); __resetPartsReadCountsForTests();
    const s = seeded();
    flag(mode !== "off");
    if (mode === "notEqual") { const row = db.select().from(conversationTurnParts).all().find((r) => r.role === "agent")!; db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, row.id)).run(); }
    out.push(await capture(s.actor, s.session.id, query, replayLines, () => mutate(s), liveLines));
  }
  return out;
}
const normalize = (lines: string[]) => lines.map((l) => l.replace(/"(id|session_id|created_at)":"[^"]*"/g, '"$1":"_"').replace(/"request_id":"[^"]*"/g, '"request_id":"_"'));

describe("the stream bytes are the same in every mode", () => {
  test("replay from 0 then live append and an approval replacement: off, on and equal, on and not equal give the same lines in the same order", async () => {
    const [off, on, notEqual] = (await threeModes("", 5, (s) => { live(s.actor, s.session.id, s.editedId)(); liveEdit(s.actor, s.editedId)(); }, 2)) as [string[], string[], string[]];
    expect(off.length).toBe(7);
    expect(JSON.parse(off[0]!)).toMatchObject({ seq: 1, type: "coding_message" });
    expect(normalize(on)).toEqual(normalize(off));
    expect(normalize(notEqual)).toEqual(normalize(off));
    expect(notEqual.join("\n")).not.toContain("tampered");
  });
  test("reconnect with a cursor: same lines in every mode, and the copy is never read", async () => {
    const results: string[][] = [];
    for (const on of [false, true]) {
      rig.restore(); rig = startRig(); __resetPartsReadCountsForTests();
      const s = seeded(); flag(on);
      results.push(await capture(s.actor, s.session.id, "?after=2", 3, live(s.actor, s.session.id, s.editedId), 1));
      expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 0, incomplete: 0, gate: 0, failed: 0 });
    }
    expect(results[0]!.length).toBe(4);
    expect(normalize(results[1]!)).toEqual(normalize(results[0]!));
  });
});

describe("only the replay may come from the copy", () => {
  /** Calls of the old full-list reader made by the time the replay lines are out (other callers of it, such as the session state, are in the count for every mode). */
  async function oldReaderCallsAtReplayEnd(on: boolean): Promise<{ atEnd: number; all: unknown[][]; lines: string[]; actor: PersonRow; sid: string }> {
    rig.restore(); rig = startRig(); __resetPartsReadCountsForTests();
    const s = seeded(); flag(on);
    const spy = spyOn(transcript, "listCodingMessages");
    let atEnd = -1;
    const lines = await capture(s.actor, s.session.id, "", 5, () => { live(s.actor, s.session.id, s.editedId)(); liveEdit(s.actor, s.editedId)(); }, 2, () => { atEnd = spy.mock.calls.length; });
    const all = spy.mock.calls.map((c) => [...c]); spy.mockRestore();
    return { atEnd, all, lines, actor: s.actor, sid: s.session.id };
  }
  test("flag on and equal: the replay is served from the copy (one read, one fewer old full read than flag off), the live tail uses the old reader and arrives exactly once, in order", async () => {
    const off = await oldReaderCallsAtReplayEnd(false);
    const on = await oldReaderCallsAtReplayEnd(true);
    expect(on.atEnd).toBe(off.atEnd - 1);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, flagOff: 0, notEqual: 0, incomplete: 0, gate: 0, failed: 0 });
    expect(on.all.length).toBeGreaterThan(on.atEnd); // the live tail still reads through the old reader
    for (const c of on.all) expect(c).toEqual([on.actor.id, on.sid]);
    const frames = on.lines.map((l) => JSON.parse(l) as { seq: number; type: string });
    expect(frames.map((f) => `${f.type}:${f.seq}`)).toEqual(["coding_message:1", "coding_message:2", "coding_message:3", "coding_message:4", "coding_message:5", "coding_message:6", "coding_message_update:2"]);
    expect(frames.filter((f) => f.type === "coding_message" && f.seq === 6).length).toBe(1);
  });
  test("flag off: the replay is the old reader with the same arguments, and the copy is never read", async () => {
    const off = await oldReaderCallsAtReplayEnd(false);
    expect(off.atEnd).toBeGreaterThanOrEqual(1);
    for (const c of off.all) expect(c).toEqual([off.actor.id, off.sid]);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 0, failed: 0, gate: 0 });
  });
  test("a cursor reconnect calls only the old reader, with flag on and an equal copy", async () => {
    const s = seeded(); flag(true);
    const spy = spyOn(transcript, "listCodingMessages");
    await capture(s.actor, s.session.id, "?after=3", 2, live(s.actor, s.session.id, s.editedId), 1);
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    spy.mockRestore();
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, polled: 0, flagOff: 0 });
  });
});

describe("any doubt before the first byte falls back to the old reader, counted", () => {
  test("a copy that differs: counted notEqual, same replay lines", async () => {
    const s = seeded(); const off = await capture(s.actor, s.session.id, "", 5, () => undefined, 0);
    flag(true);
    const row = db.select().from(conversationTurnParts).all().find((r) => r.role === "agent")!;
    db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, row.id)).run();
    const on = await capture(s.actor, s.session.id, "", 5, () => undefined, 0);
    expect(normalize(on)).toEqual(normalize(off));
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1 });
  });
  test("a parts read that throws: counted failed, same replay lines, the stream still opens", async () => {
    const s = seeded(); const off = await capture(s.actor, s.session.id, "", 5, () => undefined, 0);
    flag(true); __setPartsReadFaultForTests(() => { throw new Error("disk full"); });
    const on = await capture(s.actor, s.session.id, "", 5, () => undefined, 0);
    expect(normalize(on)).toEqual(normalize(off));
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, failed: 1 });
  });
  test("a missing copy row (unplaced): counted incomplete, same replay lines", async () => {
    const s = seeded(); const off = await capture(s.actor, s.session.id, "", 5, () => undefined, 0);
    flag(true);
    const row = db.select().from(conversationTurnParts).all()[0]!;
    db.delete(conversationTurnParts).where(eq(conversationTurnParts.id, row.id)).run();
    const on = await capture(s.actor, s.session.id, "", 5, () => undefined, 0);
    expect(normalize(on)).toEqual(normalize(off));
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, incomplete: 1 });
  });
});

describe("a flag read that throws, and a copy that lags an in-flight edit", () => {
  test("the settings read throws: the flag reads as off (counted), the stream opens and its bytes equal flag off, no end frame", async () => {
    const s = seeded(); flag(false);
    const off = await capture(s.actor, s.session.id, "", 5, live(s.actor, s.session.id, s.editedId), 1);
    rig.restore(); rig = startRig(); __resetPartsReadCountsForTests();
    const t = seeded(); flag(true);
    const real = settingsLib.getHouseholdSettingValue;
    const spy = spyOn(settingsLib, "getHouseholdSettingValue").mockImplementation(((key: string) => { if (key === "coding.read_from_parts") throw new Error("settings unreadable"); return real(key as never); }) as never);
    let on: string[];
    try { on = await capture(t.actor, t.session.id, "", 5, live(t.actor, t.session.id, t.editedId), 1); } finally { spy.mockRestore(); }
    expect(normalize(on)).toEqual(normalize(off));
    expect(on.some((l) => l.includes('"type":"end"'))).toBe(false);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, failed: expect.any(Number) });
    expect(codingReadFromPartsCounts().failed).toBeGreaterThan(0);
  });
  test("the copy lags an in-flight edit at connect time: compare not equal, fallback counted, same replay lines as flag off", async () => {
    const s = seeded();
    const off = await capture(s.actor, s.session.id, "", 5, () => undefined, 0);
    db.update(codingMessages).set({ parts: [text("Working on it, newer than the copy")] }).where(eq(codingMessages.id, s.editedId)).run();
    const offLag = await capture(s.actor, s.session.id, "", 5, () => undefined, 0);
    flag(true);
    const on = await capture(s.actor, s.session.id, "", 5, () => undefined, 0);
    expect(normalize(on)).toEqual(normalize(offLag));
    expect(on.join("\n")).toContain("newer than the copy");
    expect(off.join("\n")).not.toContain("newer than the copy");
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1 });
  });
});
