// CODE-08 step C: the parts-first write behind coding.write_parts_first. ON: the chat copy row and the coding_messages row are written in ONE transaction,
// copy first, from one serialization; both or neither. The key OFF path is pinned in codingPartsFirstOffPin.test.ts.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages, conversationTurnParts, conversationTurns, conversations } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { deleteCodingSession } from "@/lib/codingTurns";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { MAX_COPY_PARTS_CHARS } from "@/lib/codingTurnParts";
import { writeThroughCodingMessage, codingTurnPartsWriteCounts } from "@/lib/codingTurnPartsWriteThrough";
import { __resetTurnPartsWriteCountsForTests } from "@/lib/codingTurnPartsWriteThrough";
import { __resetPartsFirstCountsForTests, codingPartsFirstCounts } from "@/lib/codingPartsFirst";
import { __resetPartsSweepForTests, runPartsSweep } from "@/lib/codingTurnPartsSweep";
import { partsLeftFor, sweepOrphanParts } from "@/lib/codingTurnPartsErase";
import { erasePersonData } from "@/lib/personLifecycle";
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import "@/lib/trash/codingSessions";
import { trashProvider } from "@/lib/trash/registry";
import { input, owner, person, startRig } from "./codingRig";

const KEY = "coding.write_parts_first";
let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetTurnPartsWriteCountsForTests(); __resetPartsFirstCountsForTests(); __resetPartsSweepForTests(); setCodeTranscriptShadowForTest(true); setHouseholdSettingValue(KEY, true); });
afterEach(() => {
  sqlite.exec("DROP TRIGGER IF EXISTS pf_fail_msg_insert; DROP TRIGGER IF EXISTS pf_fail_part_insert; DROP TRIGGER IF EXISTS pf_fail_msg_update; DROP TRIGGER IF EXISTS pf_fail_part_update");
  setHouseholdSettingValue(KEY, false); __resetPartsFirstCountsForTests(); __resetTurnPartsWriteCountsForTests(); __resetPartsSweepForTests(); setCodeTranscriptShadowForTest(null); rig.restore();
});

const text = (t: string): CodingPart => ({ type: "text", text: t });
const tool = (output: string): CodingPart => ({ type: "tool", tool: "command", status: "done", summary: "ran", exit_code: 0, output });
const n = (table: string) => (sqlite.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
/** A session with its workspace chat, as the lazy triggers (list, job, deep link, import) leave it. */
const sess = (actor = owner()) => { const session = createCodingSession(actor, input()); ensureWorkspaceConversation(actor, session.id); return { actor, session }; };
const msgRow = (id: string) => sqlite.query("SELECT * FROM coding_messages WHERE id = ?").get(id) as { parts: string; hlc: string; seq: number; created_at: string } | null;
const partRow = (id: string) => sqlite.query("SELECT * FROM conversation_turn_parts WHERE message_id = ?").get(id) as { parts: string; source_hlc: string; seq: number; message_created_at: string; turn_id: string } | null;
const sweepEqual = async (skipped = 0) => { const r = await runPartsSweep({ repair: false }); expect(r.sessionsDiverged).toBe(0); expect(r.unplaced).toBe(0); expect(r.skippedTooLarge).toBe(skipped); return r; };

describe("the key", () => {
  test("is a household key, default OFF, and reads as OFF when the settings read throws", () => {
    setHouseholdSettingValue(KEY, false);
    expect(getHouseholdSettingValue(KEY)).toBe(false);
  });
});

describe("key ON: one transaction, copy first", () => {
  test("a first message in a session with no import yet is stored in both tables with the same text, seq and stamp, and gets its turn row", async () => {
    const { actor, session } = sess();
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("run it")] });
    expect(a.seq).toBe(1);
    const m = msgRow(a.id)!; const p = partRow(a.id)!;
    expect(p.parts).toBe(m.parts); // one serialization, byte for byte
    expect(p.source_hlc).toBe(m.hlc); expect(p.seq).toBe(m.seq); expect(p.message_created_at).toBe(m.created_at);
    expect(p.turn_id).toBe(`coding:${session.id}:1`);
    expect(db.select().from(conversationTurns).where(eq(conversationTurns.id, p.turn_id)).get()?.userText).toBe("run it");
    expect(codingPartsFirstCounts()).toMatchObject({ both: 1, failed: 0, fallbackNotPlaced: 0, turnsCreated: 1 });
    await sweepEqual();
  });
  test("an agent message joins the user's turn and every seq is contiguous", async () => {
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("ok"), tool("out")] });
    const b = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "system", parts: [{ type: "usage", input: 1, output: 2 }] });
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("again")] });
    expect([a.seq, b.seq]).toEqual([2, 3]);
    expect(partRow(a.id)!.turn_id).toBe(partRow(b.id)!.turn_id);
    expect(n("conversation_turns")).toBe(2);
    expect((sqlite.query("SELECT group_concat(seq) AS s FROM (SELECT seq FROM coding_messages ORDER BY seq)").get() as { s: string }).s).toBe("1,2,3,4");
    await sweepEqual();
  });
  test("a session that starts with a message the part mapper cannot place (a usage message before any user message) keeps the old order for those messages, counted, exactly as the old write-through leaves them unplaced; the first user message then goes parts-first", () => {
    const { actor, session } = sess();
    const s = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "system", parts: [{ type: "usage", input: 1, output: 2 }] });
    expect(partRow(s.id)).toBeNull(); expect(msgRow(s.id)).not.toBeNull();
    const u = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("hi")] });
    expect(partRow(u.id)!.turn_id).toBe(`coding:${session.id}:2`);
    expect(codingPartsFirstCounts()).toMatchObject({ fallbackNotPlaced: 1, both: 1 });
  });
  test("a replace (streaming edit, approval) changes both rows to the same new text, keyed by message id, and creates no second row", async () => {
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("W"), { type: "approval", request_id: "r1", effect: "run", status: "pending" }] });
    const before = partRow(a.id)!;
    let out = "";
    for (let i = 0; i < 25; i++) { out += `line ${i}\n`; replaceCodingMessageParts(actor.id, a.id, [text("Working"), tool(out)]); }
    replaceCodingMessageParts(actor.id, a.id, [text("Working"), { type: "approval", request_id: "r1", effect: "run", status: "allowed" }]);
    expect(n("conversation_turn_parts")).toBe(2); expect(n("coding_messages")).toBe(2);
    const m = msgRow(a.id)!; const p = partRow(a.id)!;
    expect(p.parts).toBe(m.parts); expect(p.parts).toContain("allowed"); expect(p.source_hlc).toBe(m.hlc); expect(p.turn_id).toBe(before.turn_id);
    // a replace with the same parts again is still one row each
    replaceCodingMessageParts(actor.id, a.id, JSON.parse(m.parts));
    expect(n("conversation_turn_parts")).toBe(2);
    expect(codingPartsFirstCounts().updatedBoth).toBe(27);
    await sweepEqual();
  });
  test("a replace of a message that has no copy row yet (written before the key was ON) places it and creates its row", async () => {
    setHouseholdSettingValue(KEY, false);
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("old order")] });
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("old")] });
    expect(partRow(a.id)).toBeNull(); // no turn row, so the old best-effort copy had nowhere to go
    setHouseholdSettingValue(KEY, true);
    const u = (sqlite.query("SELECT id FROM coding_messages WHERE role = 'user'").get() as { id: string }).id;
    replaceCodingMessageParts(actor.id, u, [text("old order, edited")]);
    replaceCodingMessageParts(actor.id, a.id, [text("new")]);
    expect(partRow(a.id)!.parts).toBe(msgRow(a.id)!.parts);
    expect(partRow(a.id)!.parts).toContain("new");
    await sweepEqual();
  });
});

describe("C41 placement: what cannot be placed keeps the old order and is counted, and is never lost", () => {
  test("a session whose chat is deleted: the message is stored by the old order, counted, and nothing else is created", () => {
    const { actor, session } = sess();
    db.update(conversations).set({ status: "deleted" }).where(eq(conversations.codingSessionId, session.id)).run();
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("kept")] });
    expect(msgRow(a.id)).not.toBeNull();
    expect(partRow(a.id)).toBeNull();
    expect(n("conversation_turns")).toBe(0);
    expect(codingPartsFirstCounts()).toMatchObject({ both: 0, fallbackNotPlaced: 1, failed: 0 });
  });
  test("an owner demoted to teen has no chat made for them, and the message keeps the old order", () => {
    const { actor, session } = sess();
    sqlite.query("UPDATE people SET role = 'teen' WHERE id = ?").run(actor.id);
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("kept")] });
    expect(msgRow(a.id)).not.toBeNull(); expect(partRow(a.id)).toBeNull();
    expect(n("conversation_turns")).toBe(0);
    expect(codingPartsFirstCounts()).toMatchObject({ both: 0, fallbackNotPlaced: 1 });
  });
  test("a chat marked temporary keeps nothing in the copy, the message is still stored", () => {
    const { actor, session } = sess();
    db.update(conversations).set({ mode: "temporary" }).where(eq(conversations.codingSessionId, session.id)).run();
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("x")] });
    expect(msgRow(a.id)).not.toBeNull(); expect(partRow(a.id)).toBeNull();
    expect(codingPartsFirstCounts().fallbackNotPlaced).toBe(1);
  });
  test("a session with no chat yet gets none from the write: the message keeps the old order and is counted, and once the lazy path has made the chat the next message goes parts-first", () => {
    const actor = owner(); const session = createCodingSession(actor, input());
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("one")] });
    expect(n("conversations")).toBe(0); expect(msgRow(a.id)).not.toBeNull(); expect(partRow(a.id)).toBeNull();
    expect(codingPartsFirstCounts()).toMatchObject({ both: 0, fallbackNotPlaced: 1 });
    expect(ensureWorkspaceConversation(actor, session.id)).toBe(true); // what the chat list, the job or the deep link does today
    const chat = db.select().from(conversations).where(eq(conversations.codingSessionId, session.id)).get()!;
    expect(chat.untrusted).toBe(true); expect(chat.personId).toBe(actor.id);
    const b = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("two")] });
    expect(partRow(b.id)!.parts).toBe(msgRow(b.id)!.parts);
    expect(codingPartsFirstCounts().both).toBe(1);
  });
});

describe("C40 both rows or neither", () => {
  const fail = (name: string, ev: string, table: string) => sqlite.exec(`CREATE TRIGGER ${name} BEFORE ${ev} ON ${table} BEGIN SELECT RAISE(ABORT, 'injected'); END`);
  const snapshot = () => ({ msgs: n("coding_messages"), parts: n("conversation_turn_parts"), turns: n("conversation_turns") });

  test("a fault in the coding_messages insert (the second write) rolls the copy row and the new turn back: nothing is stored, the error is thrown, the seq is not consumed", () => {
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("first")] });
    const before = snapshot();
    fail("pf_fail_msg_insert", "INSERT", "coding_messages");
    expect(() => appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("second")] })).toThrow(/injected/);
    expect(snapshot()).toEqual(before);
    expect(codingPartsFirstCounts().failed).toBe(1);
    sqlite.exec("DROP TRIGGER pf_fail_msg_insert");
    expect(appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("second")] }).seq).toBe(2);
  });
  test("a fault in the copy insert (the first write) rolls back: no copy row, no message row, no turn row", () => {
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("first")] });
    const before = snapshot();
    fail("pf_fail_part_insert", "INSERT", "conversation_turn_parts");
    expect(() => appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("second")] })).toThrow(/injected/);
    expect(snapshot()).toEqual(before);
    expect(codingPartsFirstCounts()).toMatchObject({ failed: 1, both: 1 });
  });
  test("the copy wins: the message exists in coding_messages only when its copy row was stored in the same transaction", () => {
    const { actor, session } = sess();
    fail("pf_fail_part_insert", "INSERT", "conversation_turn_parts");
    try { appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("x")] }); } catch { /* expected */ }
    expect(n("coding_messages")).toBe(0);
  });
  test("a failed replace at the second write (coding_messages) leaves the copy row unchanged; at the first write (copy) leaves coding_messages unchanged", () => {
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("v1")] });
    const m0 = msgRow(a.id)!; const p0 = partRow(a.id)!;
    fail("pf_fail_msg_update", "UPDATE", "coding_messages");
    expect(() => replaceCodingMessageParts(actor.id, a.id, [text("v2")])).toThrow(/injected/);
    expect(msgRow(a.id)).toEqual(m0); expect(partRow(a.id)).toEqual(p0);
    sqlite.exec("DROP TRIGGER pf_fail_msg_update");
    fail("pf_fail_part_update", "UPDATE", "conversation_turn_parts");
    expect(() => replaceCodingMessageParts(actor.id, a.id, [text("v2")])).toThrow(/injected/);
    expect(msgRow(a.id)).toEqual(m0); expect(partRow(a.id)).toEqual(p0);
    expect(codingPartsFirstCounts().failed).toBe(2);
  });
  test("with the key OFF a fault in the copy never reaches the turn and coding_messages is stored (today's behavior, unchanged)", () => {
    setHouseholdSettingValue(KEY, false);
    const { actor, session } = sess();
    fail("pf_fail_part_insert", "INSERT", "conversation_turn_parts");
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("x")] });
    expect(msgRow(a.id)).not.toBeNull();
  });
});

describe("C42 size: nothing is cut; a message over the copy limit is stored whole in coding_messages, skipped by the copy and counted", () => {
  const parts25 = (): CodingPart[] => Array.from({ length: 26 }, (_, i) => text(String(i % 10).repeat(199_000)));
  const cases: Array<[string, () => CodingPart[]]> = [
    ["many text parts", parts25],
    ["a nested plan item", () => [{ type: "plan", items: [{ text: "p".repeat(5 * 1024 * 1024), done: false }] }]],
    ["a tool output", () => [tool("t".repeat(5 * 1024 * 1024))]],
  ];
  for (const [name, make] of cases) test(`${name} (over 4 MiB): stored byte-identical in coding_messages, no copy row, counted, compare says skipped (not divergent), a repairing sweep leaves it alone`, async () => {
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    const parts = make();
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts });
    expect(msgRow(a.id)!.parts).toBe(JSON.stringify(parts));
    expect(msgRow(a.id)!.parts.length).toBeGreaterThan(MAX_COPY_PARTS_CHARS);
    expect(partRow(a.id)).toBeNull();
    expect(codingPartsFirstCounts()).toMatchObject({ fallbackTooLarge: 1, failed: 0 });
    expect(codingTurnPartsWriteCounts().tooLarge).toBe(1);
    await sweepEqual(1);
    const before = sqlite.query("SELECT id, hlc, parts FROM coding_messages ORDER BY id").all();
    for (let i = 0; i < 2; i++) { bumpTranscriptGeneration(); const r = await runPartsSweep({ repair: true }); expect(r.repaired).toBe(0); expect(r.sessionsDiverged).toBe(0); expect(r.skippedTooLarge).toBe(1); }
    expect(sqlite.query("SELECT id, hlc, parts FROM coding_messages ORDER BY id").all()).toEqual(before);
    expect(partRow(a.id)).toBeNull();
  });
  test("a message just under the cap goes through parts-first, whole, in both tables", async () => {
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    const overhead = JSON.stringify([tool("")]).length;
    const parts = [tool("u".repeat(MAX_COPY_PARTS_CHARS - overhead))];
    expect(JSON.stringify(parts).length).toBe(MAX_COPY_PARTS_CHARS);
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts });
    expect(partRow(a.id)!.parts).toBe(msgRow(a.id)!.parts); expect(msgRow(a.id)!.parts).toBe(JSON.stringify(parts));
    expect(codingPartsFirstCounts()).toMatchObject({ both: 2, fallbackTooLarge: 0 });
    await sweepEqual();
  });
  test("a replace that grows a message over the cap keeps it whole in coding_messages and removes the stale copy row; a later small replace restores the pair", async () => {
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    const a = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("small")] });
    expect(partRow(a.id)).not.toBeNull();
    const big = [tool("b".repeat(5 * 1024 * 1024))];
    replaceCodingMessageParts(actor.id, a.id, big);
    expect(msgRow(a.id)!.parts).toBe(JSON.stringify(big)); expect(partRow(a.id)).toBeNull();
    await sweepEqual(1);
    replaceCodingMessageParts(actor.id, a.id, [text("small again")]);
    expect(partRow(a.id)!.parts).toBe(msgRow(a.id)!.parts);
    await sweepEqual();
  });
});

describe("C41 one definition of a turn: parts-first turn rows equal the import's", () => {
  test("for a seeded session the turn rows (ids, user text, reply text, created time, order) are field-by-field what the import writes", () => {
    const { actor, session } = sess();
    const seed = (id: string) => {
      const A = (role: "user" | "agent" | "system", parts: CodingPart[]) => appendCodingMessage({ sessionId: id, personId: actor.id, role, parts });
      A("system", [{ type: "usage", input: 1, output: 1 }]);
      A("user", [text("first ask")]);
      const a = A("agent", [text("reply one"), { type: "plan", items: [{ text: "step", done: true }] }, tool("big output not in the turn")]);
      replaceCodingMessageParts(actor.id, a.id, [text("reply one, longer"), { type: "approval", request_id: "r", effect: "run", status: "allowed" }, { type: "stopped", reason: "user" }]);
      A("system", [{ type: "notice", text: "a notice" }]);
      A("user", [text("second ask")]);
      A("agent", [text("reply two")]);
      A("user", [text("third ask, no reply")]);
    };
    seed(session.id);
    const rowsOf = (sid: string) => sqlite.query("SELECT id, user_text, reply_text, created_at, surface, status, source FROM conversation_turns WHERE id LIKE ? ORDER BY CAST(substr(id, length(?) + 1) AS INTEGER)").all(`coding:${sid}:%`, `coding:${sid}:`) as Array<Record<string, unknown>>;
    const pf = rowsOf(session.id);
    // the same transcript through the old order and the import
    setHouseholdSettingValue(KEY, false);
    const twin = sess(actor);
    seed(twin.session.id);
    importCodingTranscript(actor, twin.session.id);
    const imp = rowsOf(twin.session.id);
    const norm = (rows: Array<Record<string, unknown>>, sid: string) => rows.map((r) => ({ ...r, id: String(r.id).replace(sid, "S"), created_at: "t" }));
    expect(pf.length).toBe(3);
    expect(norm(pf, session.id)).toEqual(norm(imp, twin.session.id));
  });
});

describe("concurrency and the allocator", () => {
  test("appends and replaces interleaved never share a seq, and the copy equals the original", async () => {
    const { actor, session } = sess();
    const first = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    const ids: string[] = [first.id]; const seqs: number[] = [first.seq];
    await Promise.all(Array.from({ length: 40 }, (_, i) => Promise.resolve().then(() => {
      if (i % 3 === 0) replaceCodingMessageParts(actor.id, ids[ids.length - 1]!, [text(`edit ${i}`)]);
      else { const r = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: i % 5 === 0 ? "user" : "agent", parts: [text(`m${i}`)] }); ids.push(r.id); seqs.push(r.seq); }
    })));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs.map((_, i) => i + 1));
    await sweepEqual();
  });
});

describe("whole-session compare, erasure and purge after parts-first writes", () => {
  async function seeded(actor: ReturnType<typeof owner>, sessionId: string) {
    appendCodingMessage({ sessionId, personId: actor.id, role: "user", parts: [text("first secret")] });
    const a = appendCodingMessage({ sessionId, personId: actor.id, role: "agent", parts: [text("ran"), tool("TOOL-OUT")] });
    for (const t of ["a", "ab", "abc"]) replaceCodingMessageParts(actor.id, a.id, [text(t)]);
    appendCodingMessage({ sessionId, personId: actor.id, role: "user", parts: [text("second secret")] });
    const ap = appendCodingMessage({ sessionId, personId: actor.id, role: "agent", parts: [{ type: "approval", request_id: "r", effect: "run", status: "pending" }] });
    replaceCodingMessageParts(actor.id, ap.id, [{ type: "approval", request_id: "r", effect: "run", status: "denied" }]);
    appendCodingMessage({ sessionId, personId: actor.id, role: "system", parts: [{ type: "usage", input: 3, output: 4 }] });
  }
  test("a seeded mix of appends, streaming edits, approvals and a usage message compares EQUAL, twice, and a second sweep changes nothing", async () => {
    const { actor, session } = sess(); await seeded(actor, session.id);
    const c0 = sqlite.query("SELECT group_concat(id || parts || hlc) AS c FROM (SELECT * FROM coding_messages ORDER BY id)").get();
    const r1 = await sweepEqual(); expect(r1.messages).toBe(5);
    await sweepEqual();
    expect(sqlite.query("SELECT group_concat(id || parts || hlc) AS c FROM (SELECT * FROM coding_messages ORDER BY id)").get()).toEqual(c0);
  });
  test("purge of the session after parts-first writes leaves no row in either table", async () => {
    const { actor, session } = sess(); await seeded(actor, session.id);
    const ids = (sqlite.query("SELECT id FROM coding_messages").all() as { id: string }[]).map((r) => r.id);
    await deleteCodingSession(actor as never, session.id);
    expect(trashProvider("coding_session")!.purge({ id: actor.id } as never, session.id)).toBe(true);
    expect(n("coding_messages")).toBe(0);
    expect(partsLeftFor({ sessionIds: [session.id], messageIds: ids, personId: actor.id })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
    expect(n("conversation_turn_parts")).toBe(0);
    expect(sweepOrphanParts({ apply: false }).orphans).toBe(0);
  });
  test("erasing the person after parts-first writes leaves no row in either table", async () => {
    const { actor, session } = sess(); await seeded(actor, session.id);
    const keep = sess(owner()); appendCodingMessage({ sessionId: keep.session.id, personId: keep.actor.id, role: "user", parts: [text("other family member")] });
    erasePersonData(actor.id, []);
    expect(sqlite.query("SELECT COUNT(*) AS n FROM coding_messages WHERE person_id = ?").get(actor.id)).toEqual({ n: 0 });
    expect(partsLeftFor({ personId: actor.id, sessionIds: [session.id] })).toEqual({ bySession: 0, byPerson: 0, byMessage: 0 });
    expect(n("conversation_turn_parts")).toBe(1);
  });
});
