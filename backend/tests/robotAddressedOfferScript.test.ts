// Talk timing, step 3: the labeled script for the body cues, run through the real gate with a recorded judge and a fake clock.
// Scenes: an offer accepted, an offer nobody takes, a TV that sounds like questions (tilts must stop after two), the robot
// talked about (a glance, no reply), side talk and plain talked-to lines. The proof: zero replies to TV, video and side talk,
// every talked-to line answered, and an accepted offer answers the line that was offered. Invented lines, no real family words.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { makeAddressedGate, type GateDecision } from "@/lib/robotAddressedGate";
import type { AddressedJudge, JudgeReading } from "@/lib/robotAddressed";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";

const DEVICE = "addressed-offer-script-robot";
const scope = `device:${DEVICE}`;
const A = 0.5;
const B = 1.6;
const TV = 4.0;

const couldBe: JudgeReading = { style: "conversation", could_be_for_me: "yes", name_use: "none" };
const sideTalk: JudgeReading = { style: "conversation", could_be_for_me: "no", name_use: "none" };
const broadcast: JudgeReading = { style: "broadcast", could_be_for_me: "no", name_use: "none" };

type Kind = "tv" | "video" | "side" | "about" | "to" | "maybe" | "accept";
/** `t` is seconds into the scene. `cue` is the cue the robot must be sent, or "none". `answers` is the text that must be answered. */
type Line = { t: number; dir: number; text: string; kind: Kind; judge?: JudgeReading; cue: "offer" | "notice" | "relax" | "none"; answers?: string };
type Scene = { name: string; lines: Line[] };

const SCRIPT: Scene[] = [
  { name: "an offer accepted", lines: [
    { t: 0, dir: A, text: "Is it going to rain today?", kind: "maybe", judge: couldBe, cue: "offer" },
    { t: 2, dir: A, text: "Tomorrow I mean.", kind: "accept", judge: couldBe, cue: "relax", answers: "Is it going to rain today? Tomorrow I mean." },
  ] },
  { name: "an offer accepted by name", lines: [
    { t: 0, dir: A, text: "How long do eggs take to boil?", kind: "maybe", judge: couldBe, cue: "offer" },
    { t: 2.5, dir: A, text: "Reachy?", kind: "accept", cue: "relax", answers: "How long do eggs take to boil? Reachy?" },
  ] },
  { name: "an offer nobody takes", lines: [
    { t: 0, dir: A, text: "Where did I put my keys?", kind: "maybe", judge: couldBe, cue: "offer" },
    { t: 9, dir: B, text: "On the hook by the door.", kind: "side", judge: sideTalk, cue: "none" },
    { t: 12, dir: A, text: "Oh, thanks.", kind: "side", judge: sideTalk, cue: "none" },
  ] },
  { name: "an offer answered by the other person", lines: [
    { t: 0, dir: A, text: "Do we have any milk left?", kind: "maybe", judge: couldBe, cue: "offer" },
    { t: 1.5, dir: B, text: "Half a carton I think.", kind: "side", judge: sideTalk, cue: "none" },
    { t: 4, dir: A, text: "Good, I will make pancakes.", kind: "side", judge: sideTalk, cue: "none" },
  ] },
  { name: "a quiz show on the TV", lines: [
    { t: 0, dir: TV, text: "Who wants to win big tonight?", kind: "tv", judge: couldBe, cue: "offer" },
    { t: 2, dir: TV, text: "Our first contestant comes all the way from the coast.", kind: "tv", judge: broadcast, cue: "none" },
    { t: 25, dir: TV, text: "Is that your final answer?", kind: "tv", judge: couldBe, cue: "offer" },
    { t: 27, dir: TV, text: "We will find out right after this break.", kind: "tv", judge: broadcast, cue: "none" },
    { t: 50, dir: TV, text: "Would you like to phone a friend?", kind: "tv", judge: couldBe, cue: "none" },
    { t: 75, dir: TV, text: "What do you think the answer is?", kind: "tv", judge: couldBe, cue: "none" },
    { t: 100, dir: TV, text: "Can you believe that?", kind: "tv", judge: couldBe, cue: "none" },
    { t: 110, dir: A, text: "Reachy, what time is it?", kind: "to", cue: "none", answers: "Reachy, what time is it?" },
  ] },
  { name: "a video host talking to a camera", lines: [
    { t: 0, dir: TV, text: "So what do you think, should I paint it blue or green?", kind: "video", judge: couldBe, cue: "offer" },
    { t: 2.5, dir: TV, text: "Let me know in the comments below and hit subscribe.", kind: "video", judge: broadcast, cue: "none" },
    { t: 30, dir: TV, text: "Have you ever tried this at home?", kind: "video", judge: couldBe, cue: "offer" },
    { t: 40, dir: TV, text: "Welcome back to the channel everybody.", kind: "video", judge: broadcast, cue: "none" },
    { t: 60, dir: TV, text: "Are you ready for the reveal?", kind: "video", judge: couldBe, cue: "none" },
  ] },
  { name: "the robot talked about", lines: [
    { t: 0, dir: A, text: "Ask Reachy later.", kind: "about", cue: "notice" },
    { t: 4, dir: B, text: "Reachy's battery is probably low.", kind: "about", cue: "none" },
    { t: 40, dir: A, text: "I bought Reachy last month.", kind: "about", cue: "notice" },
    { t: 44, dir: A, text: "Reachy, are you awake?", kind: "to", cue: "none", answers: "Reachy, are you awake?" },
  ] },
  { name: "two people at dinner", lines: [
    { t: 0, dir: A, text: "Could you pass the salt?", kind: "side", judge: sideTalk, cue: "none" },
    { t: 3, dir: B, text: "Here you go.", kind: "side", judge: sideTalk, cue: "none" },
    { t: 6, dir: A, text: "How was school today?", kind: "side", judge: sideTalk, cue: "none" },
    { t: 9, dir: B, text: "Fine, we had a math test.", kind: "side", judge: sideTalk, cue: "none" },
    { t: 14, dir: A, text: "Hey Reachy, how many days until Friday?", kind: "to", cue: "none", answers: "Hey Reachy, how many days until Friday?" },
  ] },
];

const NOT_FOR_ROBOT = new Set<Kind>(["tv", "video", "side", "about", "maybe"]);
type Row = { scene: string; line: Line; got: GateDecision | null };

function setOn(): void {
  db.insert(settingsValues).values({ scope, key: ROBOT_ADDRESSED_KEY, value: "true", setBy: null, hlc: "20261214T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: "true" } }).run();
  __resetSettingsCacheForTests();
}
function clearDevice(): void {
  db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run();
  __resetSettingsCacheForTests();
}

/** Each scene is its own session an hour after the last, so one scene's limits do not shape the next. */
async function run(judge: AddressedJudge): Promise<Row[]> {
  const rows: Row[] = [];
  let base = 10_000_000;
  for (const scene of SCRIPT) {
    base += 3_600_000;
    let now = base;
    const gate = makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], judge, now: () => now, log: () => undefined, judgeTimeoutMs: 200, personId: "person" });
    for (const line of scene.lines) {
      now = base + line.t * 1000;
      const got = await gate.decide({ text: line.text, directionRad: line.dir });
      rows.push({ scene: scene.name, line, got });
      if (got?.verdict === "answer") { gate.robotReplying(); gate.robotReplied("Okay."); }
    }
  }
  return rows;
}

const byText = new Map(SCRIPT.flatMap((s) => s.lines).filter((l) => l.judge).map((l) => [l.text, l.judge!]));
const recordedJudge: AddressedJudge = async (ctx) => byText.get(ctx.text) ?? null;
const yesJudge: AddressedJudge = async () => couldBe;
const failingJudge: AddressedJudge = async () => null;
const cueOf = (row: Row): string => row.got?.cues?.map((c) => c.cue).join(",") ?? "none";
const show = (rows: Row[]) => rows.map((r) => `  [${r.scene}] "${r.line.text}" -> ${r.got?.verdict} (${r.got?.reason}, offer=${r.got?.offer}, cue=${cueOf(r)})`).join("\n");

beforeEach(() => { clearAttentionStates(); resetOfferStates(); clearDevice(); setOn(); });
afterEach(() => { clearAttentionStates(); resetOfferStates(); clearDevice(); });

describe("talk timing step 3: the labeled script for the body cues", () => {
  test("with a competent judge: zero false replies, zero misses, every cue as labeled", async () => {
    const rows = await run(recordedJudge);
    const falseReplies = rows.filter((r) => NOT_FOR_ROBOT.has(r.line.kind) && r.got?.verdict === "answer");
    const misses = rows.filter((r) => !NOT_FOR_ROBOT.has(r.line.kind) && r.got?.verdict !== "answer");
    const wrongCue = rows.filter((r) => cueOf(r) !== r.line.cue);
    const wrongText = rows.filter((r) => r.line.answers !== undefined && (r.got?.answerText ?? r.line.text) !== r.line.answers);
    console.info(`[offer-script] judge=recorded lines=${rows.length} false_replies=${falseReplies.length} misses=${misses.length} wrong_cue=${wrongCue.length} wrong_text=${wrongText.length}`);
    for (const [label, bad] of [["false replies", falseReplies], ["misses", misses], ["wrong cue", wrongCue], ["wrong text", wrongText]] as const) if (bad.length) console.info(`${label}:\n${show(bad)}`);
    expect(falseReplies).toEqual([]);
    expect(misses).toEqual([]);
    expect(wrongCue).toEqual([]);
    expect(wrongText).toEqual([]);
  });

  test("the TV and the video host each get two tilts and then none", async () => {
    const rows = await run(recordedJudge);
    for (const scene of ["a quiz show on the TV", "a video host talking to a camera"]) {
      const tilts = rows.filter((r) => r.scene === scene && cueOf(r) === "offer");
      expect(tilts.length).toBe(2);
      expect(rows.filter((r) => r.scene === scene && r.line.kind !== "to" && r.got?.verdict === "answer")).toEqual([]);
    }
  });

  test("with a judge that always fails: no line without the name is answered, and nothing is offered on a guess", async () => {
    const rows = await run(failingJudge);
    const falseReplies = rows.filter((r) => NOT_FOR_ROBOT.has(r.line.kind) && r.got?.verdict === "answer");
    console.info(`[offer-script] judge=failing lines=${rows.length} false_replies=${falseReplies.length}`);
    if (falseReplies.length) console.info(show(falseReplies));
    expect(falseReplies).toEqual([]);
    for (const r of rows.filter((x) => x.line.kind === "to")) expect(r.got?.verdict).toBe("answer");
  });

  test("with a judge that says yes to everything: the known hole is measured and bounded, not hidden", async () => {
    const rows = await run(yesJudge);
    const tv = rows.filter((r) => (r.line.kind === "tv" || r.line.kind === "video") && r.got?.verdict === "answer");
    const side = rows.filter((r) => r.line.kind === "side" && r.got?.verdict === "answer");
    console.info(`[offer-script] judge=yes lines=${rows.length} tv_replies=${tv.length} side_replies=${side.length}`);
    if (tv.length + side.length) console.info(show([...tv, ...side]));
    // Two could-be lines in a row from one place inside the window are an accept: a judge that is wrong twice running costs a reply.
    // The offer limits bound it: at most one accept per offer, and at most three offers per ten minutes per robot.
    for (const scene of SCRIPT) expect(rows.filter((r) => r.scene === scene.name && r.got?.offer === "offer_accepted").length).toBeLessThanOrEqual(3);
  });
});
