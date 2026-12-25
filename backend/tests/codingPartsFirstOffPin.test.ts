// CODE-08 step C: with coding.write_parts_first OFF (the default) the write path is today's, statement for statement.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages, conversationTurnParts, conversations } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetTurnPartsWriteCountsForTests } from "@/lib/codingTurnPartsWriteThrough";
import { setHouseholdSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetTurnPartsWriteCountsForTests(); setCodeTranscriptShadowForTest(true); });
afterEach(() => { __resetTurnPartsWriteCountsForTests(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
function statementsOf(fn: () => void): number {
  let n = 0;
  const realPrepare = sqlite.prepare.bind(sqlite) as (...a: unknown[]) => unknown;
  const realQuery = sqlite.query.bind(sqlite) as (...a: unknown[]) => unknown;
  const prepare = spyOn(sqlite, "prepare").mockImplementation(((...args: unknown[]) => { n++; return realPrepare(...args); }) as never);
  const query = spyOn(sqlite, "query").mockImplementation(((...args: unknown[]) => { n++; return realQuery(...args); }) as never);
  try { fn(); } finally { prepare.mockRestore(); query.mockRestore(); }
  return n;
}
function seeded() {
  const actor = owner(); const session = createCodingSession(actor, input());
  expect(ensureWorkspaceConversation(actor, session.id)).toBe(true);
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
  importCodingTranscript(actor, session.id);
  getHouseholdSettingValue("coding.write_parts_first"); // warm the cached setting read
  return { actor, session };
}

describe("key OFF: statement counts of the write path are today's", () => {
  test("the key defaults to OFF", () => { expect(getHouseholdSettingValue("coding.write_parts_first")).toBe(false); });
  test("append of an agent message into a placed turn", () => {
    const { actor, session } = seeded();
    expect(statementsOf(() => { appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("On it.")] }); })).toBe(PIN.appendPlaced);
  });
  test("append of a user message with no turn row yet", () => {
    const { actor, session } = seeded();
    expect(statementsOf(() => { appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("again")] }); })).toBe(PIN.appendUnplaced);
  });
  test("append in a session with no chat", () => {
    const actor = owner(); const session = createCodingSession(actor, input()); getHouseholdSettingValue("coding.write_parts_first");
    expect(statementsOf(() => { appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("x")] }); })).toBe(PIN.appendNoChat);
  });
  test("an append opens exactly one write transaction around the seq read and the insert, a replace opens none", () => {
    const { actor, session } = seeded();
    const tx = spyOn(sqlite, "transaction");
    try {
      appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("one")] });
      expect(tx).toHaveBeenCalledTimes(1);
      const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("two")] });
      tx.mockClear();
      replaceCodingMessageParts(actor.id, a.id, [text("three")]);
      expect(tx).toHaveBeenCalledTimes(0);
    } finally { tx.mockRestore(); }
  });
  test("replace of a placed message", () => {
    const { actor, session } = seeded();
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("Wor")] });
    expect(statementsOf(() => { replaceCodingMessageParts(actor.id, a.id, [text("Working")]); })).toBe(PIN.replacePlaced);
  });
  test("coding_messages first, then the best-effort copy: a table written by the old order only", () => {
    const { actor, session } = seeded();
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("hi")] });
    expect(db.select().from(codingMessages).where(eq(codingMessages.id, a.id)).get()).toBeTruthy();
    expect(db.select().from(conversationTurnParts).where(eq(conversationTurnParts.messageId, a.id)).get()).toBeTruthy();
    expect(db.select().from(conversations).all().length).toBe(1);
  });
});
// The seq race fix wraps the old-order append's MAX(seq) read and its insert in one sqlite.transaction(...).immediate() (BEGIN IMMEDIATE ... COMMIT).
// Those two control statements run through the driver's transaction call, not prepare or query, so the counted statements are the SAME eight, five and six as before:
// the statement list (MAX(seq) read, coding_messages insert, the write-through reads and its one insert) is unchanged and only the wrapper is new (one transaction per append, none for a replace).
const PIN = { appendPlaced: 8, appendUnplaced: 8, appendNoChat: 5, replacePlaced: 6 };
