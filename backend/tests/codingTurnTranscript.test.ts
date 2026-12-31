// CODE-08 step D, reader 8: the turn engine's transcript read, behind its own key coding.read_parts_internal (needs coding.read_from_parts and coding.write_parts_first too).
// The model must be told the same bytes whichever table answers: every shape below is read with the key OFF and ON and compared as text.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { conversationTurnParts, people } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { submitTurn, turnFinished } from "@/lib/codingTurns";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { appendCodingMessage, listCodingMessages, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __resetPartsReadCountsForTests, __setPartsReadFaultForTests, codingReadFromPartsCounts } from "@/lib/codingReadFromParts";
import { __resetPartsFirstCountsForTests, codingPartsFirstCounts } from "@/lib/codingPartsFirst";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { nextHlc } from "@/lib/hlc";
import { __resetTurnPartsWriteCountsForTests } from "@/lib/codingTurnPartsWriteThrough";
import { __resetTurnTranscriptCountsForTests, codingTurnTranscriptCounts, compactionContextOf, readCodingTranscriptForTurn, TURN_READS_PART_FIELDS } from "@/lib/codingTurnTranscript";
import { MAX_COPY_PARTS_CHARS } from "@/lib/codingTurnParts";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { setHouseholdSettingValue, setValue, getHouseholdSettingValue } from "@/lib/settings";
import { input, owner, person, settled, startRig } from "./codingRig";

const K3 = "coding.read_parts_internal"; const K1 = "coding.read_from_parts"; const K2 = "coding.write_parts_first";
let rig: ReturnType<typeof startRig>;
const keys = (k1: boolean, k2: boolean, k3: boolean) => { setHouseholdSettingValue(K1, k1); setHouseholdSettingValue(K2, k2); setHouseholdSettingValue(K3, k3); };
const reset = () => { __resetPartsReadCountsForTests(); __resetPartsFirstCountsForTests(); __resetTurnPartsWriteCountsForTests(); __resetTurnTranscriptCountsForTests(); };
beforeEach(() => { rig = startRig(); reset(); setCodeTranscriptShadowForTest(true); keys(false, false, false); });
afterEach(() => { keys(false, false, false); reset(); setCodeTranscriptShadowForTest(null); rig.restore(); });

const text = (t: string): CodingPart => ({ type: "text", text: t });
const tool = (output: string, summary = "ran tests"): CodingPart => ({ type: "tool", tool: "command", status: "done", summary, exit_code: 0, output });
const bytes = (m: unknown) => JSON.stringify(m);
const sess = (actor = owner()) => { const session = createCodingSession(actor, input()); expect(ensureWorkspaceConversation(actor, session.id)).toBe(true); return { actor, session }; };

/** A session of mixed parts (text, unicode, a big tool output, a question, a plan, approvals, errors, a compaction marker, usage), written parts-first. */
function mixed(opts: { tooLarge?: boolean; underCap?: boolean } = {}) {
  keys(true, true, false);
  const { actor, session } = sess();
  const add = (role: "user" | "agent" | "system", parts: CodingPart[]) => appendCodingMessage({ sessionId: session.id, personId: actor.id, role, parts });
  add("user", [text("fix the thermostat bug — café ☕ 日本語 🙂")]);
  const a = add("agent", [text("Looking."), tool("x".repeat(300_000)), { type: "question", request_id: "q1", question: "Which file?", options: ["a.ts", "b.ts"], suggested: 1 }]);
  replaceCodingMessageParts(actor.id, a.id, [text("Looking."), tool("x".repeat(300_000)), { type: "question", request_id: "q1", question: "Which file?", options: ["a.ts", "b.ts"], suggested: 1 }, { type: "plan", items: [{ text: "read", done: true }, { text: "patch", done: false }] }, { type: "approval", request_id: "r1", effect: "run", status: "allowed", detail: "bun test" }]);
  add("user", [text("b.ts")]);
  add("agent", [text("Patched."), { type: "stopped", reason: "error", code: "model_unreachable" }]);
  if (opts.underCap) { const overhead = JSON.stringify([tool("")]).length; add("agent", [tool("u".repeat(MAX_COPY_PARTS_CHARS - overhead), "")]); }
  if (opts.tooLarge) add("agent", [tool("t".repeat(5 * 1024 * 1024))]);
  add("system", [{ type: "usage", input: 10, output: 5 }]);
  const kept = add("user", [text("keep me")]);
  add("agent", [text("kept reply"), tool("ok", "kept tool")]);
  add("system", [{ type: "compaction", label: "Thread compacted", text: "Summary: the thermostat bug is fixed — ☕", keep_from_seq: kept.seq }]);
  add("user", [text("and the next thing")]);
  return { actor, session };
}
const off = (personId: string, sessionId: string) => { const was = keysNow(); keys(false, false, false); try { return bytes(readCodingTranscriptForTurn(personId, sessionId)); } finally { keys(...was); } };
const keysNow = (): [boolean, boolean, boolean] => [getHouseholdSettingValue(K1) === true, getHouseholdSettingValue(K2) === true, getHouseholdSettingValue(K3) === true];

describe("the key", () => {
  test("coding.read_parts_internal is a household boolean, off by default, one sentence, and only an owner or admin may change it", () => {
    const key = getRegistryKey(K3)!;
    expect(key).toMatchObject({ scope: "household", selector: "boolean", default: false });
    expect(key.help).not.toContain(". ");
    expect(getHouseholdSettingValue(K3)).toBe(false);
    expect(setValue(person("adult"), "household", K3, true).ok).toBe(false);
    expect(setValue(person("teen"), "household", K3, true).ok).toBe(false);
  });
  test("each of the three keys is independently OFF: only all three ON reads the copy", () => {
    const { actor, session } = mixed();
    const combos: Array<[boolean, boolean, boolean, boolean]> = [[false, false, false, false], [true, true, false, false], [false, true, true, false], [true, false, true, false], [false, false, true, false], [true, true, true, true]];
    for (const [k1, k2, k3, copy] of combos) {
      reset(); keys(k1, k2, k3);
      readCodingTranscriptForTurn(actor.id, session.id);
      expect(codingTurnTranscriptCounts().served, `keys ${k1} ${k2} ${k3}`).toBe(copy ? 1 : 0);
      expect(codingTurnTranscriptCounts().keyOff, `keys ${k1} ${k2} ${k3}`).toBe(copy ? 0 : 1);
    }
  });
});

describe("byte-identical prompt text, key OFF and ON", () => {
  test("mixed parts including a message just under the 4 MiB cap: served from the copy, the list and the compaction context are the same bytes", () => {
    const { actor, session } = mixed({ underCap: true });
    const offBytes = off(actor.id, session.id);
    const offContext = compactionContextOf(listCodingMessages(actor.id, session.id));
    expect(offContext).toContain("Summary: the thermostat bug is fixed — ☕");
    expect(offContext).toContain("user: keep me");
    reset(); keys(true, true, true);
    const on = readCodingTranscriptForTurn(actor.id, session.id);
    expect(bytes(on)).toBe(offBytes);
    expect(compactionContextOf(on)).toBe(offContext);
    expect(codingTurnTranscriptCounts()).toMatchObject({ served: 1, fallback: 0, failed: 0 });
    expect(codingReadFromPartsCounts().served).toBe(1);
  });
  test("a message over the cap has NO copy row: the whole read comes from coding_messages, the same bytes, counted as a fallback", () => {
    const { actor, session } = mixed({ tooLarge: true });
    expect(codingPartsFirstCounts().fallbackTooLarge).toBe(1);
    const offBytes = off(actor.id, session.id);
    reset(); keys(true, true, true);
    expect(bytes(readCodingTranscriptForTurn(actor.id, session.id))).toBe(offBytes);
    expect(codingTurnTranscriptCounts()).toMatchObject({ served: 0, fallback: 1 });
    expect(codingReadFromPartsCounts().incomplete).toBe(1);
  });
  test("a stale copy (the newest row dropped) and a different copy (a changed part) both read coding_messages, same bytes", () => {
    const { actor, session } = mixed();
    const offBytes = off(actor.id, session.id);
    const newest = sqlite.query("SELECT id FROM conversation_turn_parts ORDER BY seq DESC LIMIT 1").get() as { id: string };
    sqlite.query("DELETE FROM conversation_turn_parts WHERE id = ?").run(newest.id);
    reset(); keys(true, true, true);
    expect(bytes(readCodingTranscriptForTurn(actor.id, session.id))).toBe(offBytes);
    expect(codingTurnTranscriptCounts()).toMatchObject({ served: 0, fallback: 1 });
    const second = sqlite.query("SELECT id, parts FROM conversation_turn_parts ORDER BY seq LIMIT 1").get() as { id: string; parts: string };
    sqlite.query("UPDATE conversation_turn_parts SET parts = ? WHERE id = ?").run(JSON.stringify([text("tampered")]), second.id);
    reset(); keys(true, true, true);
    expect(bytes(readCodingTranscriptForTurn(actor.id, session.id))).toBe(offBytes);
    expect(codingTurnTranscriptCounts()).toMatchObject({ served: 0, fallback: 1 });
  });
  test("a read fault never throws and never changes the bytes", () => {
    const { actor, session } = mixed();
    const offBytes = off(actor.id, session.id);
    reset(); keys(true, true, true);
    __setPartsReadFaultForTests(() => { throw new Error("boom"); });
    try { expect(bytes(readCodingTranscriptForTurn(actor.id, session.id))).toBe(offBytes); } finally { __setPartsReadFaultForTests(null); }
    expect(codingTurnTranscriptCounts()).toMatchObject({ served: 0, fallback: 1 });
    expect(codingReadFromPartsCounts().failed).toBe(1);
  });
  test("the real prompt: the message the agent receives after a compaction is the same text with the key OFF and ON", async () => {
    const { actor, session } = mixed();
    rig.agent.autoFinish();
    const turn = async () => { const t = submitTurn(actor, session.id, "go on"); await settled(); await turnFinished(t.turn_id); await settled(); };
    keys(true, true, false); await turn();
    keys(true, true, true); reset(); await turn();
    const prompts = rig.agent.calls.map((c) => c.message);
    expect(prompts.length).toBe(2);
    expect(prompts[0]).toContain("Summary: the thermostat bug is fixed");
    expect(prompts[1]).toBe(prompts[0]!);
    expect(codingTurnTranscriptCounts().served).toBeGreaterThan(0);
  });
});

describe("the gates are unchanged", () => {
  /** The SQL text prepared while fn runs. */
  const sqlOf = (fn: () => void): string[] => {
    const seen: string[] = [];
    const realPrepare = sqlite.prepare.bind(sqlite) as (...a: unknown[]) => unknown;
    const realQuery = sqlite.query.bind(sqlite) as (...a: unknown[]) => unknown;
    const p = spyOn(sqlite, "prepare").mockImplementation(((...a: unknown[]) => { seen.push(String(a[0])); return realPrepare(...a); }) as never);
    const q = spyOn(sqlite, "query").mockImplementation(((...a: unknown[]) => { seen.push(String(a[0])); return realQuery(...a); }) as never);
    try { fn(); } finally { p.mockRestore(); q.mockRestore(); }
    return seen;
  };
  const readsParts = (sql: string[]) => sql.some((q) => q.includes("conversation_turn_parts"));
  for (const role of ["teen", "child"] as const) {
    test(`a demoted owner (${role}) gets the OFF bytes from coding_messages and the copy table is never read`, () => {
      const { actor, session } = mixed();
      const offBytes = off(actor.id, session.id);
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run();
      reset(); keys(true, true, true);
      let on = "";
      const sql = sqlOf(() => { on = bytes(readCodingTranscriptForTurn(actor.id, session.id)); });
      expect(on).toBe(offBytes);
      expect(readsParts(sql)).toBe(false);
      expect(sql.some((q) => q.includes("coding_messages"))).toBe(true);
      expect(codingTurnTranscriptCounts()).toMatchObject({ served: 0, fallback: 1 });
      expect(codingReadFromPartsCounts()).toMatchObject({ gate: 1, served: 0 });
    });
  }
  test("another person, and an admin reading a child's workspace session, get nothing and the copy table is never read", () => {
    const { actor, session } = mixed();
    db.update(people).set({ role: "child" }).where(eq(people.id, actor.id)).run();
    const admin = owner(); const other = person("adult");
    for (const who of [admin, other]) {
      reset(); keys(true, true, true);
      let out: unknown[] = [{}];
      const sql = sqlOf(() => { out = readCodingTranscriptForTurn(who.id, session.id); });
      expect(out).toEqual([]);
      expect(readsParts(sql)).toBe(false);
      expect(codingTurnTranscriptCounts().served).toBe(0);
    }
  });
  test("no route and no chat, search, summary or memory code imports the reader; only the coding engine does", () => {
    const root = join(import.meta.dir, "..", "src");
    const importers: string[] = [];
    const walk = (dir: string) => { for (const name of readdirSync(dir)) { const p = join(dir, name); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts") && readFileSync(p, "utf8").includes("codingTurnTranscript")) importers.push(p.slice(root.length + 1)); } };
    walk(root);
    expect(importers.sort()).toEqual(["lib/codingCheckpoints.ts", "lib/codingComputerHistory.ts", "lib/codingPi.ts", "lib/codingRewind.ts", "lib/codingTurnTranscript.ts", "lib/codingTurns.ts"]);
  });
});

describe("key OFF is today's code path, statement for statement; ON costs are measured", () => {
  const count = (fn: () => void): number => {
    let n = 0;
    const realPrepare = sqlite.prepare.bind(sqlite) as (...a: unknown[]) => unknown;
    const realQuery = sqlite.query.bind(sqlite) as (...a: unknown[]) => unknown;
    const p = spyOn(sqlite, "prepare").mockImplementation(((...a: unknown[]) => { n++; return realPrepare(...a); }) as never);
    const q = spyOn(sqlite, "query").mockImplementation(((...a: unknown[]) => { n++; return realQuery(...a); }) as never);
    try { fn(); } finally { p.mockRestore(); q.mockRestore(); }
    return n;
  };
  test("key OFF: the same statements as listCodingMessages alone (pinned: 1)", () => {
    const { actor, session } = mixed();
    keys(true, true, false);
    getHouseholdSettingValue(K3); getHouseholdSettingValue(K1); getHouseholdSettingValue(K2);
    expect(count(() => { listCodingMessages(actor.id, session.id); })).toBe(1);
    expect(count(() => { readCodingTranscriptForTurn(actor.id, session.id); })).toBe(1);
  });
  test("key OFF, cold: the very first read of the three keys adds only the settings lookups (one each at most), every later read is the single messages statement", () => {
    const { actor, session } = sess();
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
    const cold = count(() => { readCodingTranscriptForTurn(actor.id, session.id); });
    expect(cold).toBeLessThanOrEqual(2); // key 3 is the first of the three read, and OFF stops there: one lookup plus the messages statement
    expect(count(() => { readCodingTranscriptForTurn(actor.id, session.id); })).toBe(1);
    expect(count(() => { readCodingTranscriptForTurn(actor.id, session.id); })).toBe(1);
  });
  test("key ON: a first read compares (statements counted), a second read in the same state reuses the verdict", () => {
    const { actor, session } = mixed();
    keys(true, true, true);
    const first = count(() => { readCodingTranscriptForTurn(actor.id, session.id); });
    const second = count(() => { readCodingTranscriptForTurn(actor.id, session.id); });
    console.log(`reader8 statements on a small session: first ${first}, second ${second}`);
    expect(first).toBeGreaterThan(1);
    expect(second).toBeLessThan(first);
    expect(codingTurnTranscriptCounts().served).toBe(2);
  });
  test("a 1400 message session: OFF and ON statements and milliseconds (10 runs, median and range)", () => {
    keys(true, true, false);
    const { actor, session } = sess();
    for (let i = 0; i < 700; i++) { appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text(`question ${i}`)] }); appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text(`answer ${i}`), tool("o".repeat(200))] }); }
    expect(listCodingMessages(actor.id, session.id).length).toBe(1400);
    const timed = (fn: () => void) => { const t: number[] = []; for (let i = 0; i < 10; i++) { const s = performance.now(); fn(); t.push(performance.now() - s); } t.sort((a, b) => a - b); return `${t[4]!.toFixed(2)} ms (${t[0]!.toFixed(2)}-${t[9]!.toFixed(2)})`; };
    const offBytes = bytes(listCodingMessages(actor.id, session.id));
    keys(true, true, false);
    getHouseholdSettingValue(K3);
    const offN = count(() => { readCodingTranscriptForTurn(actor.id, session.id); });
    const offT = timed(() => { readCodingTranscriptForTurn(actor.id, session.id); });
    keys(true, true, true);
    reset();
    const onFirstN = count(() => { readCodingTranscriptForTurn(actor.id, session.id); });
    const onWarmN = count(() => { readCodingTranscriptForTurn(actor.id, session.id); });
    const onT = timed(() => { readCodingTranscriptForTurn(actor.id, session.id); });
    expect(bytes(readCodingTranscriptForTurn(actor.id, session.id))).toBe(offBytes);
    console.log(`READER8 1400 messages: OFF ${offN} statement ${offT}; ON first read ${onFirstN} statements, warm ${onWarmN} statements ${onT}`);
    expect(offN).toBe(1);
  }, 120_000);
  test("erasure is untouched: the reader only reads (no row is written)", () => {
    const { actor, session } = mixed();
    keys(true, true, true);
    const before = [sqlite.query("SELECT COUNT(*) AS n FROM conversation_turn_parts").get(), sqlite.query("SELECT COUNT(*) AS n FROM coding_messages").get(), sqlite.query("SELECT MAX(hlc) AS h FROM coding_messages").get(), sqlite.query("SELECT MAX(source_hlc) AS h FROM conversation_turn_parts").get()];
    readCodingTranscriptForTurn(actor.id, session.id);
    expect([sqlite.query("SELECT COUNT(*) AS n FROM conversation_turn_parts").get(), sqlite.query("SELECT COUNT(*) AS n FROM coding_messages").get(), sqlite.query("SELECT MAX(hlc) AS h FROM coding_messages").get(), sqlite.query("SELECT MAX(source_hlc) AS h FROM conversation_turn_parts").get()]).toEqual(before);
    expect(db.select().from(conversationTurnParts).all().length).toBeGreaterThan(0);
  });
});

/** Two coding_messages rows with the SAME seq (the old order under two processes can leave this), their copy rows written in the opposite order. */
function tied() {
  keys(true, true, false);
  const { actor, session } = sess();
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("go")] });
  const at = new Date().toISOString();
  const ins = (id: string, t: string) => sqlite.query("INSERT INTO coding_messages (id, session_id, person_id, seq, role, parts, created_at, hlc) VALUES (?, ?, ?, 2, 'agent', ?, ?, ?)").run(id, session.id, actor.id, JSON.stringify([text(t)]), at, nextHlc());
  ins("zzz1", "first written"); ins("aaa2", "second written"); // rowid order: zzz1, aaa2
  writeThroughCodingMessage("aaa2"); writeThroughCodingMessage("zzz1"); // copy rows the other way round
  appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "user", parts: [text("after")] });
  return { actor, session };
}
describe("two messages with the same seq", () => {
  test("the whole read falls back to coding_messages (OFF order), counted as a duplicate seq", () => {
    const { actor, session } = tied();
    const offList = listCodingMessages(actor.id, session.id);
    expect(offList.filter((m) => m.seq === 2).map((m) => m.id)).toEqual(["zzz1", "aaa2"]);
    reset(); keys(true, true, true);
    const on = readCodingTranscriptForTurn(actor.id, session.id);
    expect(on.filter((m) => m.seq === 2).map((m) => m.id)).toEqual(["zzz1", "aaa2"]);
    expect(bytes(on)).toBe(bytes(offList));
    expect(codingTurnTranscriptCounts()).toMatchObject({ served: 0, fallback: 1, fallbackDuplicateSeq: 1 });
  });
  test("the mixed byte-identical session carries a tie too and still reads the same bytes", () => {
    const { actor, session } = mixed({ underCap: true });
    const at = new Date().toISOString();
    sqlite.query("INSERT INTO coding_messages (id, session_id, person_id, seq, role, parts, created_at, hlc) VALUES ('tie-b', ?, ?, 1, 'user', ?, ?, ?)").run(session.id, actor.id, JSON.stringify([text("tie")]), at, nextHlc());
    writeThroughCodingMessage("tie-b");
    const offBytes = off(actor.id, session.id);
    reset(); keys(true, true, true);
    expect(bytes(readCodingTranscriptForTurn(actor.id, session.id))).toBe(offBytes);
    expect(codingTurnTranscriptCounts().served).toBe(0);
  });
});

describe("only these fields of a part are read from the copy", () => {
  test("a copy row whose keys are in another order gives the same prompt text, resume check, changes dedupe and hasPrior", () => {
    const { actor, session } = mixed();
    const first = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [{ type: "changes", files: [{ path: "a.ts", additions: 1, deletions: 0 }], total: 1 }, { type: "stopped", reason: "user" }] });
    const shuffle = (v: unknown): unknown => Array.isArray(v) ? v.map(shuffle) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, shuffle(x)])) : v;
    for (const r of sqlite.query("SELECT id, parts FROM conversation_turn_parts").all() as { id: string; parts: string }[]) sqlite.query("UPDATE conversation_turn_parts SET parts = ? WHERE id = ?").run(JSON.stringify(shuffle(JSON.parse(r.parts))), r.id);
    const offList = readOff(actor.id, session.id);
    reset(); keys(true, true, true);
    const on = readCodingTranscriptForTurn(actor.id, session.id);
    expect(codingTurnTranscriptCounts().served).toBe(1); // equal content counts as equal: the copy IS served, with its keys in another order
    expect(bytes(on)).not.toBe(bytes(offList)); // the served JSON differs...
    expect(bytes(turnReads(on))).toBe(bytes(turnReads(offList))); // ...but everything the five sites read is the same
    expect(compactionContextOf(on)).toBe(compactionContextOf(offList));
    expect(first.id).toBeTruthy();
  });
  test("the five sites read only the fields in TURN_READS_PART_FIELDS", () => {
    const root = join(import.meta.dir, "..", "src", "lib");
    const used = new Set<string>();
    for (const f of ["codingTurns.ts", "codingPi.ts", "codingTurnTranscript.ts"]) {
      const lines = readFileSync(join(root, f), "utf8").split("\n");
      // The 16 lines after each read of the transcript are where its parts are used (the live engine events elsewhere in these files are another thing).
      lines.forEach((l, i) => { if (!/readCodingTranscriptForTurn\(|compactionContextOf\(transcript/.test(l) || l.startsWith("export function")) return; for (const w of lines.slice(i, i + 16)) for (const m of w.matchAll(/\b(?:p|part|marker|lastPart)\.(\w+)\b/g)) used.add(m[1]!); });
    }
    expect(used.size).toBeGreaterThan(0);
    for (const f of used) expect(TURN_READS_PART_FIELDS).toContain(f as never);
  });
});
const readOff = (personId: string, sessionId: string) => { const was = keysNow(); keys(false, false, false); try { return readCodingTranscriptForTurn(personId, sessionId); } finally { keys(...was); } };
/** What the turn engine takes from a transcript: ids, seq, role, and for each part only the fields it reads. */
const turnReads = (list: ReturnType<typeof listCodingMessages>) => list.map((m) => ({ id: m.id, seq: m.seq, role: m.role, parts: m.parts.map((p) => p.type === "text" ? [p.type, p.text] : p.type === "tool" ? [p.type, p.tool, p.summary] : p.type === "compaction" ? [p.type, p.text, p.keep_from_seq] : p.type === "changes" ? [p.type, p.files.map((f) => [f.path, f.additions, f.deletions])] : [p.type]) }));
