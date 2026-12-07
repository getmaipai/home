// LOOP-LADDER-01: the graded repeat detector. Pure counters and structure only
// (RULES.md rules 1 and 6): it never reads the person's wording, only call
// fingerprints and outcome fingerprints.
import { describe, expect, test } from "bun:test";
import {
  LADDER_END_AFTER,
  LADDER_NOTE,
  LADDER_NOTE_AT,
  LADDER_REFUSE_AT,
  WRITE_TOOLS,
  callFingerprint,
  ladderVerdict,
  outcomeFingerprint,
  type LadderCall,
} from "./progress";

const A = { tool: "websearch", args: { expression: "same words" } };
const B = { tool: "weather", args: { place: "home" } };

/** n identical copies of a call, all succeeded with the given result text. */
function same(tool: string, args: unknown, n: number, text = "three results"): LadderCall[] {
  return Array.from({ length: n }, () => ({ tool, args, status: "succeeded" as const, text }));
}

describe("callFingerprint", () => {
  test("folds case, trimming and inner whitespace runs", () => {
    expect(callFingerprint("mail", { q: "Mail  X " })).toBe(callFingerprint("mail", { q: "mail x" }));
  });
  test("sorts object keys recursively", () => {
    expect(callFingerprint("x", { b: 1, a: { d: 2, c: 3 } })).toBe(callFingerprint("x", { a: { c: 3, d: 2 }, b: 1 }));
  });
  test("different values differ", () => {
    expect(callFingerprint("mail", { q: "mail x" })).not.toBe(callFingerprint("mail", { q: "mail y" }));
    expect(callFingerprint("mail", { q: "mail x" })).not.toBe(callFingerprint("inbox", { q: "mail x" }));
  });
  test("numbers, booleans and null pass through as is", () => {
    expect(callFingerprint("t", { n: 1, b: true, z: null })).toBe(callFingerprint("t", { z: null, b: true, n: 1 }));
    expect(callFingerprint("t", { n: 1 })).not.toBe(callFingerprint("t", { n: 2 }));
  });
});

describe("outcomeFingerprint", () => {
  test("folds the text the same way and ignores later characters", () => {
    const head = "the forecast is mild";
    const tail = "x".repeat(210);
    expect(outcomeFingerprint("weather", "succeeded", `  ${head.toUpperCase()}   `)).toBe(outcomeFingerprint("weather", "succeeded", `${head}   `));
    expect(outcomeFingerprint("weather", "succeeded", `${head} ${tail}`)).toBe(outcomeFingerprint("weather", "succeeded", `${head} ${tail} and still more words beyond two hundred characters`));
  });
  test("a different status or tool differs", () => {
    expect(outcomeFingerprint("weather", "failed", "nothing")).not.toBe(outcomeFingerprint("weather", "succeeded", "nothing"));
    expect(outcomeFingerprint("weather", "succeeded", "nothing")).not.toBe(outcomeFingerprint("news", "succeeded", "nothing"));
  });
});

describe("ladderVerdict", () => {
  test("constants", () => {
    expect(LADDER_NOTE_AT).toBe(3);
    expect(LADDER_REFUSE_AT).toBe(5);
    expect(LADDER_END_AFTER).toBe(3);
    expect(LADDER_NOTE.length).toBeGreaterThan(20);
  });

  test("the first and second call run", () => {
    expect(ladderVerdict([], A)).toEqual({ action: "run", repeats: 1 });
    expect(ladderVerdict(same(A.tool, A.args, 1), A).action).toBe("run");
  });

  test("the third identical call gets a note, the fifth is refused", () => {
    expect(ladderVerdict(same(A.tool, A.args, 2), A)).toEqual({ action: "note", repeats: 3 });
    expect(ladderVerdict(same(A.tool, A.args, 3), A)).toEqual({ action: "note", repeats: 4 });
    expect(ladderVerdict(same(A.tool, A.args, 4), A)).toEqual({ action: "refuse", repeats: 5 });
    expect(ladderVerdict(same(A.tool, A.args, 5), A)).toEqual({ action: "refuse", repeats: 6 });
  });

  test("a trailing space on an argument is the same call", () => {
    const spaced = { tool: "mail", args: { action: "search", query: "mail x " } };
    const prior = same(spaced.tool, { action: "search", query: "mail x" }, 4);
    expect(ladderVerdict(prior, spaced)).toEqual({ action: "refuse", repeats: 5 });
  });

  test("an A,B,A,B,A cycle reaches note then refuse; repeats need not be consecutive", () => {
    const seq: LadderCall[] = [];
    const seen: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const call = i % 2 === 0 ? A : B;
      seen.push(ladderVerdict(seq, call).repeats.toString() + ":" + ladderVerdict(seq, call).action);
      seq.push({ ...call, status: "succeeded", text: "ok" });
    }
    // A at i=0,2,4,6 and B at i=1,3,5,7: each reaches note on its third sighting.
    expect(seen[0]).toBe("1:run");
    expect(seen[2]).toBe("2:run");
    expect(seen[4]).toBe("3:note");
    expect(seen[6]).toBe("4:note");
    expect(seen[5]).toBe("3:note");
    seq.push({ ...A, status: "succeeded", text: "ok" });
    expect(ladderVerdict(seq, A).action).toBe("refuse");
  });

  test("a landed write resets everything", () => {
    const before = same(A.tool, A.args, 4);
    const wrote: LadderCall = { tool: "send_message", args: { to: "marlow" }, status: "succeeded", wrote: true };
    expect(ladderVerdict([...before, wrote], A)).toEqual({ action: "run", repeats: 1 });
  });

  test("the same outcome with slightly different arguments still counts", () => {
    const prior: LadderCall[] = [
      { tool: "websearch", args: { expression: "V series cancelled" }, status: "succeeded", text: "no results" },
      { tool: "websearch", args: { expression: "why was V cancelled" }, status: "succeeded", text: "No Results " },
    ];
    // Two priors of the same tool with the same folded outcome; this one makes three.
    expect(ladderVerdict(prior, { tool: "websearch", args: { expression: "V series cancellation reason" } }).repeats).toBe(3);
    expect(ladderVerdict(prior, { tool: "websearch", args: { expression: "V series cancellation reason" } }).action).toBe("note");
  });

  test("three refusals in a row then another refused call ends the run", () => {
    const prior: LadderCall[] = [
      ...same(A.tool, A.args, 4),
      { ...A, status: "failed", refused: true },
      { ...A, status: "failed", refused: true },
      { ...A, status: "failed", refused: true },
    ];
    expect(ladderVerdict(prior, A).action).toBe("end");
  });

  test("three refusals do not end it when the next call would run", () => {
    const prior: LadderCall[] = [
      { ...A, status: "failed", refused: true },
      { ...A, status: "failed", refused: true },
      { ...A, status: "failed", refused: true },
    ];
    expect(ladderVerdict(prior, B).action).toBe("run");
  });

  test("refused calls still count towards the repeats", () => {
    const prior: LadderCall[] = [...same(A.tool, A.args, 2), { ...A, status: "failed", refused: true }];
    expect(ladderVerdict(prior, A).repeats).toBe(4);
  });

  test("an outcome with no result text says nothing about sameness", () => {
    // A research run whose searches return rows but no reply line is not the same call over again.
    const prior: LadderCall[] = [
      { tool: "websearch", args: { expression: "one" }, status: "succeeded" },
      { tool: "websearch", args: { expression: "two" }, status: "succeeded" },
      { tool: "websearch", args: { expression: "three" }, status: "succeeded" },
      { tool: "websearch", args: { expression: "four" }, status: "succeeded" },
    ];
    expect(ladderVerdict(prior, { tool: "websearch", args: { expression: "five" } })).toEqual({ action: "run", repeats: 1 });
  });

  test("WRITE_TOOLS holds the tools that land something", () => {
    for (const id of ["generate_image", "send_message", "start_project", "edit_music"]) expect(WRITE_TOOLS.has(id)).toBe(true);
    expect(WRITE_TOOLS.has("websearch")).toBe(false);
  });
});
