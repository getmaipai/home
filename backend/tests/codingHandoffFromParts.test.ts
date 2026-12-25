// CODE-08 step 5d: the Continue-on-your-computer handoff reads the transcript through the shared copy reader behind coding.read_from_parts (OFF by default).
// The handoff text must be byte for byte the old reader's: flag off, flag on with an equal copy, flag on with any doubt (counted fallback). Nothing new may appear in it.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { Database } from "bun:sqlite";
import { db, dbPath } from "@/db";
import { codingMessages, conversationTurnParts, conversations, people } from "@/db/schema";
import * as transcript from "@/lib/codingTranscript";
import * as settings from "@/lib/settings";
import { createCodingSession, updateSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetPartsReadCountsForTests, __setPartsReadFaultForTests, codingReadFromPartsCounts } from "@/lib/codingReadFromParts";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { sessionHandoff } from "@/lib/codingHandoff";
import type { PersonRow } from "@/types";
import { input, owner, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(true); settings.setHouseholdSettingValue("coding.read_from_parts", false); });
afterEach(() => { __resetPartsReadCountsForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
const flag = (on: boolean) => settings.setHouseholdSettingValue("coding.read_from_parts", on);

/** A session with a chat, a copied transcript, streaming edits, an approval that was replaced and a question. */
function seeded() {
  const actor = owner();
  const session = createCodingSession(actor, input());
  updateSession(session.id, { state: "working" }); // an idle wire would add its own failure-line compare to the counts below
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("fix the bug")] });
  importCodingTranscript(actor, session.id);
  const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("Wor")] });
  replaceCodingMessageParts(actor.id, a.id, [text("Working")]);
  const tool: CodingPart = { type: "tool", tool: "command", status: "done", summary: "ran tests", exit_code: 0, output: "ok\n" };
  replaceCodingMessageParts(actor.id, a.id, [text("Working on it."), tool, { type: "approval", request_id: "r1", effect: "run", status: "pending", detail: "bun test" }]);
  replaceCodingMessageParts(actor.id, a.id, [text("Working on it."), tool, { type: "approval", request_id: "r1", effect: "run", status: "allowed", detail: "bun test" }]);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("thanks, one more")] });
  importCodingTranscript(actor, session.id);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "question", request_id: "q1", question: "Which file?", options: ["a.ts", "b.ts"], suggested: 1 }] });
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "system", parts: [{ type: "usage", input: 10, output: 5 }] });
  for (const m of db.select().from(codingMessages).where(eq(codingMessages.sessionId, session.id)).all()) writeThroughCodingMessage(m.id);
  __resetPartsReadCountsForTests();
  return { actor, session };
}
const rows = (sessionId: string) => db.select().from(conversationTurnParts).all().filter((r) => db.select().from(codingMessages).where(eq(codingMessages.id, r.messageId)).get()?.sessionId === sessionId);

describe("the handoff is the same either way", () => {
  test("flag off, flag on with an equal copy: identical output, the copy really used, and no copy-only field appears", async () => {
    const { actor, session } = seeded();
    expect(rows(session.id).length).toBe(5);
    const off = await sessionHandoff(actor, session.id);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, flagOff: 1 });
    flag(true);
    const on = await sessionHandoff(actor, session.id);
    expect(on).toEqual(off);
    expect(JSON.stringify(on)).toBe(JSON.stringify(off));
    expect(Object.keys(on).sort()).toEqual(["left_out", "patch", "summary", "transcript"]);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 1, gate: 0, notEqual: 0, incomplete: 0, failed: 0 });
    expect(off.transcript).toContain("Working on it.");
    expect(off.transcript).toContain("Which file?");
    for (const r of rows(session.id)) for (const secret of [r.hlc, r.sourceHlc, r.turnId, r.id, r.messageId]) if (secret) expect(on.transcript).not.toContain(secret);
  });
  test("a copy that differs falls back to the old reader, counted: same output, tampered text never shown", async () => {
    const { actor, session } = seeded();
    const off = await sessionHandoff(actor, session.id);
    const row = rows(session.id).find((r) => r.role === "agent")!;
    db.update(conversationTurnParts).set({ parts: [text("tampered")] }).where(eq(conversationTurnParts.id, row.id)).run();
    flag(true);
    const on = await sessionHandoff(actor, session.id);
    expect(on).toEqual(off);
    expect(on.transcript).not.toContain("tampered");
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, notEqual: 1 });
  });
  test("a message the copy skipped as too large falls back, counted incomplete: same output", async () => {
    const { actor, session } = seeded();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "tool", tool: "command", status: "done", summary: "big", output: "x".repeat(4 * 1024 * 1024 + 10) }] });
    const off = await sessionHandoff(actor, session.id);
    flag(true);
    expect(await sessionHandoff(actor, session.id)).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, incomplete: 1 });
  });
  test("an unplaced message (no turn row to hang from) falls back, counted incomplete: same output", async () => {
    const { actor, session } = seeded();
    const gone = rows(session.id)[0]!;
    db.delete(conversationTurnParts).where(eq(conversationTurnParts.id, gone.id)).run();
    const off = await sessionHandoff(actor, session.id);
    flag(true);
    expect(await sessionHandoff(actor, session.id)).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, incomplete: 1 });
  });
  test("a parts read that throws falls back, counted failed: same output", async () => {
    const { actor, session } = seeded();
    const off = await sessionHandoff(actor, session.id);
    flag(true);
    __setPartsReadFaultForTests(() => { throw new Error("disk full"); });
    expect(await sessionHandoff(actor, session.id)).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, failed: 1 });
  });
  test("a flag read that throws counts as off: same output, old reader used", async () => {
    const { actor, session } = seeded();
    const off = await sessionHandoff(actor, session.id);
    flag(true);
    const real = settings.getHouseholdSettingValue;
    const spy = spyOn(settings, "getHouseholdSettingValue").mockImplementation(((key: string) => { if (key === "coding.read_from_parts") throw new Error("settings down"); return real(key as never); }) as never);
    try { expect(await sessionHandoff(actor, session.id)).toEqual(off); } finally { spy.mockRestore(); }
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, failed: 1 });
  });
  test("a session with no chat of its own to read the copy through (the gate says no) is answered by the old reader, counted gate: same output", async () => {
    const { actor, session } = seeded();
    const off = await sessionHandoff(actor, session.id);
    db.update(conversations).set({ codingSessionId: null }).where(eq(conversations.codingSessionId, session.id)).run();
    flag(true);
    expect(await sessionHandoff(actor, session.id)).toEqual(off);
    expect(codingReadFromPartsCounts()).toMatchObject({ served: 0, gate: 1, failed: 0 });
  });
  test("a demoted owner and another adult get the same answer or refusal as with the flag off; the copy is never served to either", async () => {
    const { actor, session } = seeded();
    db.update(people).set({ role: "teen" }).where(eq(people.id, actor.id)).run();
    const teen = db.select().from(people).where(eq(people.id, actor.id)).get()! as PersonRow;
    const settle = async (p: PersonRow) => { try { return await sessionHandoff(p, session.id); } catch (e) { return String(e); } };
    const offTeen = await settle(teen); const offStranger = await settle(person("adult"));
    flag(true);
    expect(await settle(teen)).toEqual(offTeen);
    expect(await settle(person("adult"))).toEqual(offStranger);
    expect(codingReadFromPartsCounts().served).toBe(0);
  });
});

describe("the old reader is called with the same arguments", () => {
  test("flag off: listCodingMessages(person id, session id) once, and the output is the same as with the spy absent", async () => {
    const { actor, session } = seeded();
    const plain = await sessionHandoff(actor, session.id);
    const spy = spyOn(transcript, "listCodingMessages");
    try {
      const out = await sessionHandoff(actor, session.id);
      expect(spy.mock.calls).toEqual([[actor.id, session.id]]);
      expect(out).toEqual(plain);
    } finally { spy.mockRestore(); }
  });
  test("flag on with an equal copy: the old full list is not called; flag on and not equal: called once with the same arguments", async () => {
    const { actor, session } = seeded();
    flag(true);
    const spy = spyOn(transcript, "listCodingMessages");
    try {
      await sessionHandoff(actor, session.id);
      expect(spy.mock.calls.length).toBe(0);
      // Changed by a script on its own connection: data_version drops the remembered EQUAL verdict from the read above.
      const other = new Database(dbPath);
      try { other.query("UPDATE conversation_turn_parts SET parts = ? WHERE id = ?").run(JSON.stringify([text("tampered")]), rows(session.id)[0]!.id); } finally { other.close(); }
      await sessionHandoff(actor, session.id);
      expect(spy.mock.calls).toEqual([[actor.id, session.id]]);
    } finally { spy.mockRestore(); }
  });
});
