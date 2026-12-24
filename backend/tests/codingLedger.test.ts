// CODE-14 (pure parts): measure-first fix mode. The run uses fixed verbs, keeps a ledger, and ends with a "not verified" list:
// every fix that was not measured before it or not verified after it.
import { describe, expect, test } from "bun:test";
import { VERBS, addEntry, emptyLedger, notVerified, ledgerLines, parseLedgerLines } from "@/lib/codingLedger";

describe("addEntry", () => {
  test("the verbs are fixed: measure, fix, verify, note", () => {
    expect([...VERBS]).toEqual(["measure", "fix", "verify", "note"]);
  });
  test("each entry gets the next number and the ledger is not mutated", () => {
    const a = addEntry(emptyLedger(), { verb: "measure", text: "tests fail: 3 of 40", evidence: "exit 1" });
    const b = addEntry(a, { verb: "fix", text: "guard null in parse()" });
    expect(emptyLedger().entries).toHaveLength(0);
    expect(a.entries.map((e) => e.n)).toEqual([1]);
    expect(b.entries.map((e) => e.n)).toEqual([1, 2]);
  });
  test("an unknown verb is rejected", () => {
    expect(() => addEntry(emptyLedger(), { verb: "guess" as never, text: "x" })).toThrow(/verb/i);
  });
});

describe("notVerified", () => {
  test("a fix after a measure and followed by a verify with evidence is verified", () => {
    let l = addEntry(emptyLedger(), { verb: "measure", text: "3 failing", evidence: "exit 1" });
    l = addEntry(l, { verb: "fix", text: "guard null" });
    l = addEntry(l, { verb: "verify", text: "0 failing", evidence: "exit 0", fixes: [2] });
    expect(notVerified(l)).toEqual([]);
  });
  test("a fix with no verify is listed with a plain reason", () => {
    let l = addEntry(emptyLedger(), { verb: "measure", text: "3 failing", evidence: "exit 1" });
    l = addEntry(l, { verb: "fix", text: "guard null" });
    expect(notVerified(l)).toEqual([{ n: 2, text: "guard null", reason: "no verify after this fix" }]);
  });
  test("a verify without evidence does not count", () => {
    let l = addEntry(emptyLedger(), { verb: "measure", text: "3 failing", evidence: "exit 1" });
    l = addEntry(l, { verb: "fix", text: "guard null" });
    l = addEntry(l, { verb: "verify", text: "looks fine", fixes: [2] });
    expect(notVerified(l)[0]?.reason).toBe("no verify after this fix");
  });
  test("a fix with no measure before it is listed as having no baseline", () => {
    let l = addEntry(emptyLedger(), { verb: "fix", text: "rename x" });
    l = addEntry(l, { verb: "verify", text: "0 failing", evidence: "exit 0", fixes: [1] });
    expect(notVerified(l)).toEqual([{ n: 1, text: "rename x", reason: "nothing was measured before this fix" }]);
  });
  test("a verify names only the fixes it covers", () => {
    let l = addEntry(emptyLedger(), { verb: "measure", text: "a", evidence: "exit 1" });
    l = addEntry(l, { verb: "fix", text: "one" });
    l = addEntry(l, { verb: "fix", text: "two" });
    l = addEntry(l, { verb: "verify", text: "ok", evidence: "exit 0", fixes: [2] });
    expect(notVerified(l).map((x) => x.n)).toEqual([3]);
  });
});

describe("ledgerLines", () => {
  test("one plain line per entry: number, verb, text, and the evidence in brackets when there is some", () => {
    let l = addEntry(emptyLedger(), { verb: "measure", text: "3 failing", evidence: "exit 1" });
    l = addEntry(l, { verb: "note", text: "flaky on CI" });
    expect(ledgerLines(l)).toEqual(["1 measure: 3 failing [exit 1]", "2 note: flaky on CI"]);
  });
});

test("line protocol accepts only known assistant text lines and counts unknown verbs", () => {
  expect(parseLedgerLines("tool output: LEDGER fix: ignored\nLEDGER fix: real\nLEDGER bogus: ignored\nLEDGER verify: passed (fixes 3)")).toEqual({
    entries: [{ verb: "fix", text: "real" }, { verb: "verify", text: "passed", evidence: "passed", fixes: [3] }], unknown: 1,
  });
});

test("line protocol caps entries at 50 and truncates each entry to 500 characters", () => {
  const entries = Array.from({ length: 55 }, (_, i) => `LEDGER note: ${String(i).padStart(2, "0")}${"x".repeat(600)}`).join("\n");
  const parsed = parseLedgerLines(entries);
  expect(parsed.entries).toHaveLength(50);
  expect(parsed.entries[0]?.text).toHaveLength(500);
});

test("several entries on one line split at each known marker, in order", () => {
  // The shape the live run 3 agent wrote, from the pieces its stored row quotes (the full original was not saved).
  const line = "LEDGER measure: npm test showed 1 of 2 tests failing [exit 1], LEDGER fix: changed slugify.mjs regex from /[^a-z]+/g to /[^a-z0-9]+/g, LEDGER verify: npm test re-run shows 2 pass / 0 fail [exit 0] (fixes 2), LEDGER note: none";
  expect(parseLedgerLines(line).entries.map((e) => [e.verb, e.text, e.fixes])).toEqual([["measure", "npm test showed 1 of 2 tests failing [exit 1]", undefined], ["fix", "changed slugify.mjs regex from /[^a-z]+/g to /[^a-z0-9]+/g", undefined], ["verify", "npm test re-run shows 2 pass / 0 fail", [2]], ["note", "none", undefined]]);
});
test("a normal one-per-line text is unchanged, an unknown verb mid-line is not split, a marker inside brackets is not split, other lines are never split", () => {
  expect(parseLedgerLines("LEDGER measure: a\nLEDGER fix: b").entries.map((e) => e.text)).toEqual(["a", "b"]);
  expect(parseLedgerLines("LEDGER measure: a, LEDGER blah: b")).toMatchObject({ entries: [{ verb: "measure", text: "a, LEDGER blah: b" }], unknown: 0 });
  expect(parseLedgerLines("LEDGER verify: ok [saw LEDGER fix: x] (fixes 2)").entries).toHaveLength(1);
  expect(parseLedgerLines("see: LEDGER fix: a, LEDGER note: b").entries).toHaveLength(0);
  expect(parseLedgerLines("LEDGER blah: x").unknown).toBe(1);
});
