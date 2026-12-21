// Talk timing, step 1: the robot answers only on positive evidence that a line was meant for it.
// This is the labeled script the gate is scored on: TV dialogue (short and long), a video host talking to a camera,
// two people talking to each other, the robot talked about, the robot talked to, lines with no name that could be for
// it, follow-ups and dismissals. A "false reply" is an answer to a line that was not for the robot; a "miss" is no
// answer to a line that was. Both must be zero. No model runs here: the judge is a recording of what a competent
// judge returns, then a judge that always fails, then a judge that says yes to everything.
import { describe, expect, test } from "bun:test";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { FOR_ROBOT, NOT_FOR_ROBOT, SCRIPT, falseReplies, misses, runScript as run, show } from "./fixtures/robotAddressedScript";


const byText = new Map(SCRIPT.flatMap((s) => s.lines).filter((l) => l.judge).map((l) => [l.text, l.judge!]));
const recordedJudge: AddressedJudge = async (ctx) => byText.get(ctx.text) ?? null;
const failingJudge: AddressedJudge = async () => null;
const yesJudge: AddressedJudge = async () => ({ style: "conversation", could_be_for_me: "yes", name_use: "none" });

describe("talk timing step 1: the labeled script", () => {
  test("the script covers every kind and is about 80 lines", () => {
    const lines = SCRIPT.flatMap((s) => s.lines);
    expect(lines.length).toBeGreaterThanOrEqual(80);
    // The kinds step 2 added live in EVIDENCE_SCRIPT (robotAddressedEvidenceScript.test.ts).
    const stepTwo = new Set(["tv_named", "seen_no_name", "unseen_named"]);
    for (const kind of [...NOT_FOR_ROBOT, ...FOR_ROBOT].filter((k) => !stepTwo.has(k))) expect(lines.some((l) => l.kind === kind)).toBe(true);
  });

  test("with a competent judge: zero false replies, zero misses, and every line gets its expected step", async () => {
    const rows = await run(recordedJudge);
    const wrong = falseReplies(rows);
    const missed = misses(rows);
    const off = rows.filter((r) => r.got.verdict !== r.line.expect);
    console.info(`[addressed-script] judge=recorded lines=${rows.length} false_replies=${wrong.length} misses=${missed.length} wrong_step=${off.length}`);
    if (wrong.length) console.info(`false replies:\n${show(wrong)}`);
    if (missed.length) console.info(`misses:\n${show(missed)}`);
    if (off.length) console.info(`wrong step:\n${show(off)}`);
    expect(wrong).toEqual([]);
    expect(missed).toEqual([]);
    expect(off).toEqual([]);
    for (const r of rows) expect(r.got.reason).not.toBe("");
  });

  test("with a judge that always fails: still zero false replies, and only judge-only lines fall back to an offer", async () => {
    const rows = await run(failingJudge);
    const wrong = falseReplies(rows);
    const missed = misses(rows);
    console.info(`[addressed-script] judge=failing lines=${rows.length} false_replies=${wrong.length} misses=${missed.length}`);
    if (wrong.length) console.info(`false replies:\n${show(wrong)}`);
    expect(wrong).toEqual([]);
    // A follow-up the rules cannot vouch for (no direction, or a video ignored from the same place) needs the judge: with none, silence.
    expect(missed.every((r) => (r.line.kind === "to_judge" && r.got.verdict === "offer") || (r.line.kind === "followup" && r.got.verdict === "ignore"))).toBe(true);
    // A failed judge with no name heard is silence, never an offer.
    for (const r of rows.filter((x) => x.line.kind === "tv_short" || x.line.kind === "tv_long" || x.line.kind === "video")) expect(r.got.verdict).toBe("ignore");
  });

  test("with a judge that says yes to everything: a line with no name is never answered outside a follow-up", async () => {
    const rows = await run(yesJudge);
    const noName = rows.filter((r) => ["tv_short", "tv_long", "video", "side", "maybe", "dismissal"].includes(r.line.kind));
    const wrong = noName.filter((r) => r.got.verdict === "answer");
    console.info(`[addressed-script] judge=yes lines=${noName.length} false_replies=${wrong.length}`);
    if (wrong.length) console.info(`false replies:\n${show(wrong)}`);
    expect(wrong).toEqual([]);
  });
});

describe("talk timing step 4b: the follow-up window needs more than time", () => {
  const scene = SCRIPT.filter((s) => s.name === "Video beside the person, follow-up window open");
  test("a video line inside the window is never answered, whatever the judge says; the person's follow-up is answered by the judge", async () => {
    for (const judge of [recordedJudge, failingJudge, yesJudge]) {
      const rows = await run(judge, scene);
      for (const r of rows.filter((x) => x.line.kind === "video")) expect(r.got.verdict).not.toBe("answer");
    }
    const rows = await run(recordedJudge, scene);
    expect(rows.filter((r) => r.line.kind === "video").map((r) => r.got.verdict)).toEqual(["ignore", "ignore", "ignore", "ignore", "ignore"]);
    expect(rows.find((r) => r.line.kind === "to")?.got.verdict).toBe("answer");
    const follow = rows.find((r) => r.line.kind === "followup");
    expect(follow?.got.verdict).toBe("answer");
    expect(follow?.got.judged).toBe(true);
  });

  // Owner report 2026-12-20: the first line after the robot's reply needs no name, direction known or not.
  test("the first line after a reply is a rule follow-up with no known direction", async () => {
    const rows = await run(failingJudge, SCRIPT.filter((s) => s.name === "Follow-up with no direction reading"));
    expect(rows[1]?.got).toMatchObject({ verdict: "answer", reason: "follow_up" });
  });

  test("a follow-up from the person's direction with nothing ignored nearby stays a rule answer, with no judge", async () => {
    const rows = await run(failingJudge, SCRIPT.filter((s) => s.name === "Follow-ups and dismissals"));
    const spain = rows.find((r) => r.line.text === "And what about Spain?");
    expect(spain?.got).toMatchObject({ verdict: "answer", reason: "follow_up" });
    expect(spain?.got.judged).toBeUndefined();
  });
});
