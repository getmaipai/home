// CODE-08 step 4: the dual write. coding_messages stays the reader; every write is copied into conversation_turn_parts, best effort, counted on failure.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { codingMessages, codingSessions, conversationTurnParts, conversationTurns, conversations } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { deleteCodingSession } from "@/lib/codingTurns";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { MAX_COPY_PARTS_CHARS, mapMessagesToTurnParts, canonicalJson, type CodingMessageRow } from "@/lib/codingTurnParts";
import { compareTurnParts } from "@/lib/codingTurnPartsShadow";
import { __resetTurnPartsWriteCountsForTests, __setTurnPartsFaultForTests, codingTurnPartsWriteCounts, writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { erasePersonData } from "@/lib/personLifecycle";
import { setHouseholdSettingValue } from "@/lib/settings";
import "@/lib/trash/codingSessions";
import { trashProvider } from "@/lib/trash/registry";
import { input, owner, person, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetTurnPartsWriteCountsForTests(); setCodeTranscriptShadowForTest(true); });
afterEach(() => { __resetTurnPartsWriteCountsForTests(); setCodeTranscriptShadowForTest(null); setHouseholdSettingValue("coding.deletion_follows_conversation", true); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
function workspace(actor = owner()) {
  const session = createCodingSession(actor, input());
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  const chat = db.select().from(conversations).where(eq(conversations.codingSessionId, session.id)).get()!;
  return { actor, session, chat };
}
const rows = () => db.select().from(conversationTurnParts).all();
const sourceRows = (sessionId: string): CodingMessageRow[] => db.select().from(codingMessages).where(eq(codingMessages.sessionId, sessionId)).all()
  .map((r) => ({ id: r.id, sessionId: r.sessionId, personId: r.personId, seq: r.seq, role: r.role, parts: r.parts as unknown[], createdAt: r.createdAt, hlc: r.hlc }));

describe("write-through copies a coding message into conversation_turn_parts", () => {
  test("an append writes one row equal to the mapper's output for that message", () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("run it")] });
    importCodingTranscript(actor, session.id); // the import is what gives the turn a row to hang from
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("On it."), { type: "tool", tool: "command", status: "done", summary: "ran tests", exit_code: 0, output: "ok\n" }] });
    expect(rows().length).toBe(1);
    const src = sourceRows(session.id);
    const turnIds = new Set(db.select({ id: conversationTurns.id }).from(conversationTurns).all().map((t) => t.id));
    const expected = mapMessagesToTurnParts(session.id, src, turnIds, () => "x").parts.find((p) => p.messageId === a.id)!;
    const got = rows()[0]!;
    expect({ ...got, hlc: "", parts: canonicalJson(got.parts) }).toEqual({ ...expected, hlc: "", parts: canonicalJson(expected.parts) });
    expect(got.hlc).not.toBe(""); expect(got.hlc).not.toBe(got.sourceHlc);
    expect(codingTurnPartsWriteCounts()).toMatchObject({ written: 1, failed: 0 });
  });
  test("a replace (streaming edit, resolved approval) updates the same row in place", () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    importCodingTranscript(actor, session.id);
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("Wor"), { type: "approval", request_id: "r1", effect: "run", status: "pending", detail: "bun test" }] });
    const before = rows()[0]!;
    replaceCodingMessageParts(actor.id, a.id, [text("Working on it."), { type: "approval", request_id: "r1", effect: "run", status: "allowed", detail: "bun test" }]);
    expect(rows().length).toBe(1);
    const after = rows()[0]!;
    expect(after.id).toBe(before.id);
    expect(canonicalJson(after.parts)).toBe(canonicalJson(db.select().from(codingMessages).where(eq(codingMessages.id, a.id)).get()!.parts));
    expect(JSON.stringify(after.parts)).toContain("allowed");
    expect(after.sourceHlc).toBe(db.select().from(codingMessages).where(eq(codingMessages.id, a.id)).get()!.hlc);
    expect(after.hlc).not.toBe(before.hlc);
    expect(codingTurnPartsWriteCounts()).toMatchObject({ written: 1, updated: 1 });
  });
  test("a message with no turn row to hang from is counted unplaced and not written", () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("no import yet")] });
    expect(rows()).toEqual([]);
    expect(codingTurnPartsWriteCounts()).toMatchObject({ written: 0, unplaced: 1, failed: 0 });
    const loose = createCodingSession(actor, input()); // a session with no chat at all
    appendCodingMessage({ sessionId: loose.id, personId: actor.id, role: "user", parts: [text("x")] });
    expect(rows()).toEqual([]);
  });
  test("a failure in the copy is counted, never reaches the turn, and coding_messages is still correct", () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    importCodingTranscript(actor, session.id);
    __setTurnPartsFaultForTests(() => { throw new Error("disk full"); });
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("still answered")] });
    replaceCodingMessageParts(actor.id, a.id, [text("still answered, edited")]);
    expect(codingTurnPartsWriteCounts()).toMatchObject({ failed: 2, written: 0 });
    expect(rows()).toEqual([]);
    const stored = db.select().from(codingMessages).where(eq(codingMessages.id, a.id)).get()!;
    expect(stored.parts).toEqual([text("still answered, edited")]);
    expect(stored.seq).toBe(2);
  });
  test("running it again writes nothing new", () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    importCodingTranscript(actor, session.id);
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("done")] });
    const snapshot = JSON.stringify(rows());
    writeThroughCodingMessage(a.id); writeThroughCodingMessage(a.id);
    expect(JSON.stringify(rows())).toBe(snapshot);
    expect(codingTurnPartsWriteCounts()).toMatchObject({ written: 1, updated: 0, unchanged: 2 });
  });
  test("a message in a chat that is not the owner's session chat is never copied", () => {
    const { actor, session } = workspace();
    const other = person("adult");
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    importCodingTranscript(actor, session.id);
    const m = appendCodingMessage({ sessionId: session.id, personId: other.id, role: "agent", parts: [text("not yours")] });
    expect(rows().some((r) => r.messageId === m.id)).toBe(false);
  });
});

describe("the copy leaves with its message", () => {
  const seed = (actor: ReturnType<typeof owner>, sessionId: string) => {
    appendCodingMessage({ sessionId, personId: actor.id, role: "user", parts: [text("go")] });
    importCodingTranscript(actor, sessionId);
    appendCodingMessage({ sessionId, personId: actor.id, role: "agent", parts: [text("done")] });
  };
  test("purging a session removes its part rows even when the chat's turns outlive it", async () => {
    setHouseholdSettingValue("coding.deletion_follows_conversation", false);
    const { actor, session } = workspace(); seed(actor, session.id);
    expect(rows().length).toBe(1);
    await deleteCodingSession(actor, session.id);
    expect(trashProvider("coding_session")!.purge({ id: actor.id } as never, session.id)).toBe(true);
    expect(rows()).toEqual([]);
    expect(db.select().from(codingSessions).where(eq(codingSessions.id, session.id)).get()).toBeUndefined();
  });
  test("person erasure removes that person's part rows and keeps another person's", () => {
    const mine = workspace(); const theirs = workspace(person("adult"));
    seed(mine.actor, mine.session.id); seed(theirs.actor, theirs.session.id);
    expect(rows().length).toBe(2);
    erasePersonData(mine.actor.id, []);
    const left = rows();
    expect(left.length).toBe(1);
    const turnOwner = db.select({ p: conversationTurns.personId }).from(conversationTurns).where(eq(conversationTurns.id, left[0]!.turnId)).get();
    expect(turnOwner?.p).toBe(theirs.actor.id);
    expect((sqlite.query("SELECT COUNT(*) AS n FROM conversation_turn_parts WHERE turn_id NOT IN (SELECT id FROM conversation_turns)").get() as { n: number }).n).toBe(0);
  });
});

describe("one reader of the copy", () => {
  test("no source file outside the writer, the pure mapper, the shadow compare, the eraser, the one switched reader (step 5a), the divergence sweep and the schema touches conversation_turn_parts", () => {
    const allowed = new Set(["codingTurnPartsWriteThrough.ts", "codingPartsFirst.ts", "codingTurnParts.ts", "codingTurnPartsShadow.ts", "codingTurnPartsErase.ts", "codingReadFromParts.ts", "codingTurnPartsSweep.ts", "schema.ts", "hlc.ts", "schema-version.ts"]);
    const hits: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) { if (name !== "migrations") walk(p); } else if (p.endsWith(".ts") && !allowed.has(name) && /conversationTurnParts|conversation_turn_parts/.test(readFileSync(p, "utf8"))) hits.push(p); } };
    walk(join(import.meta.dir, "..", "src"));
    expect(hits).toEqual([]); // every delete lives in codingTurnPartsErase.ts (CODE-08 C43)
  });
});

describe("shadow compare after real writes", () => {
  test("every placed message compares EQUAL after appends, streaming edits and an approval replacement", () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("first")] });
    importCodingTranscript(actor, session.id);
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("A")] });
    for (const t of ["Al", "Alp", "Alpha"]) replaceCodingMessageParts(actor.id, a.id, [text(t)]);
    const ap = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "approval", request_id: "r", effect: "run", status: "pending" }] });
    replaceCodingMessageParts(actor.id, ap.id, [{ type: "approval", request_id: "r", effect: "run", status: "allowed" }]);
    const placed = new Set(rows().map((r) => r.messageId));
    const src = sourceRows(session.id).filter((m) => placed.has(m.id));
    const report = compareTurnParts(src, rows().map((r) => ({ ...r, parts: r.parts as unknown[] })));
    expect(report.ok).toBe(true);
    expect(report.messageCount).toBe(2);
  });
});

describe("placement follows the turn row, and a huge message is skipped", () => {
  test("a message written before its own turn row exists moves to the right turn on its next replace; re-runs change nothing", () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("one")] });
    importCodingTranscript(actor, session.id);
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("a1")] });
    const u2 = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("two")] });
    const first = db.select().from(codingMessages).where(eq(codingMessages.sessionId, session.id)).all().find((m) => m.seq === 1)!;
    expect(rows().find((r) => r.messageId === u2.id)!.turnId).toBe(`coding:${session.id}:${first.seq}`); // provisional: its own turn does not exist yet
    importCodingTranscript(actor, session.id); // the turn coding:<s>:3 now exists
    replaceCodingMessageParts(actor.id, u2.id, [text("two, edited")]);
    expect(rows().find((r) => r.messageId === u2.id)!.turnId).toBe(`coding:${session.id}:3`);
    expect(codingTurnPartsWriteCounts().moved).toBe(1);
    const snap = JSON.stringify(rows());
    writeThroughCodingMessage(u2.id); writeThroughCodingMessage(u2.id);
    expect(JSON.stringify(rows())).toBe(snap);
    expect(rows().filter((r) => r.messageId === u2.id).length).toBe(1);
  });
  test("unplaced counts a message once, not on every replace", () => {
    const { actor, session } = workspace();
    const m = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("x")] });
    for (const t of ["xx", "xxx", "xxxx"]) replaceCodingMessageParts(actor.id, m.id, [text(t)]);
    expect(codingTurnPartsWriteCounts().unplaced).toBe(1);
  });
  test("parts above the size limit are skipped and counted once, and the compare names them as skipped", () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    importCodingTranscript(actor, session.id);
    const big = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "tool", tool: "command", status: "done", summary: "big", output: "x".repeat(MAX_COPY_PARTS_CHARS) }] });
    replaceCodingMessageParts(actor.id, big.id, [{ type: "tool", tool: "command", status: "done", summary: "big2", output: "y".repeat(MAX_COPY_PARTS_CHARS) }]);
    expect(rows().some((r) => r.messageId === big.id)).toBe(false);
    expect(codingTurnPartsWriteCounts()).toMatchObject({ tooLarge: 1, failed: 0 });
    const report = compareTurnParts(sourceRows(session.id).filter((m) => m.id === big.id), [], MAX_COPY_PARTS_CHARS);
    expect(report.ok).toBe(true);
    expect(report.skippedTooLarge).toEqual([big.id]);
  });
  test("a message that grows past the limit loses its stale copy", () => {
    const { actor, session } = workspace();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    importCodingTranscript(actor, session.id);
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("small")] });
    expect(rows().some((r) => r.messageId === a.id)).toBe(true);
    replaceCodingMessageParts(actor.id, a.id, [text("z".repeat(MAX_COPY_PARTS_CHARS))]);
    expect(rows().some((r) => r.messageId === a.id)).toBe(false);
  });
});
