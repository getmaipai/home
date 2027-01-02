// Talk timing, step 2: the labeled script with what the robot saw on each line. A TV voice that says the name from a place with no
// face is not answered; a person in view at the voice is answered with no name when the judge agrees; a person off camera who says
// the name is answered before the robot has looked; a person elsewhere in view changes nothing. No model runs here.
import { describe, expect, test } from "bun:test";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { EVIDENCE_SCRIPT, falseReplies, misses, runScript, show } from "./fixtures/robotAddressedScript";

const byText = new Map(EVIDENCE_SCRIPT.flatMap((s) => s.lines).filter((l) => l.judge).map((l) => [l.text, l.judge!]));
const recordedJudge: AddressedJudge = async (ctx) => byText.get(ctx.text) ?? null;
const failingJudge: AddressedJudge = async () => null;
const yesJudge: AddressedJudge = async () => ({ style: "conversation", could_be_for_me: "yes", name_use: "to" });

describe("talk timing step 2: the labeled script with what the robot saw", () => {
  test("the script covers the four cases", () => {
    const lines = EVIDENCE_SCRIPT.flatMap((s) => s.lines);
    expect(lines.every((l) => l.ev !== undefined)).toBe(true);
    for (const kind of ["tv_named", "seen_no_name", "unseen_named"]) expect(lines.some((l) => l.kind === kind)).toBe(true);
    expect(lines.some((l) => l.ev === "elsewhere" && l.kind === "tv_short")).toBe(true);
  });

  test("with a competent judge: zero false replies, zero misses, and every line gets its expected step", async () => {
    const rows = await runScript(recordedJudge, EVIDENCE_SCRIPT);
    const wrong = falseReplies(rows);
    const missed = misses(rows);
    const off = rows.filter((r) => r.got.verdict !== r.line.expect);
    console.info(`[addressed-evidence-script] judge=recorded lines=${rows.length} false_replies=${wrong.length} misses=${missed.length} wrong_step=${off.length}`);
    if (wrong.length) console.info(`false replies:\n${show(wrong)}`);
    if (missed.length) console.info(`misses:\n${show(missed)}`);
    if (off.length) console.info(`wrong step:\n${show(off)}`);
    expect(wrong).toEqual([]);
    expect(missed).toEqual([]);
    expect(off).toEqual([]);
    const reasons = new Map(rows.map((r) => [r.line.text, r.got.reason]));
    expect(reasons.get("Richie, get over here.")).toBe("name_no_face");
    expect(reasons.get("What's the weather like tomorrow?")).toBe("face_could_be");
    expect(reasons.get("Did you feed the dog?")).toBe("judge_could_be");
  });

  test("with a judge that always fails: zero false replies, and a named line is still answered", async () => {
    const rows = await runScript(failingJudge, EVIDENCE_SCRIPT);
    expect(falseReplies(rows)).toEqual([]);
    expect(misses(rows).every((r) => r.line.kind === "seen_no_name")).toBe(true);
  });

  test("with a judge that says yes to everything: nothing from a place with no face, or with a person only elsewhere, is answered", async () => {
    const rows = await runScript(yesJudge, EVIDENCE_SCRIPT);
    // The wake phrase itself is the one line answered from such a place (owner, 2027-01-02).
    const wrong = rows.filter((r) => (r.line.ev === "empty" || r.line.ev === "elsewhere") && r.got.verdict === "answer" && r.line.kind !== "tv_wake");
    if (wrong.length) console.info(`false replies:\n${show(wrong)}`);
    expect(wrong).toEqual([]);
  });
});
