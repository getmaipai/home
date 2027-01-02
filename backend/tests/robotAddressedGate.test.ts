// Talk timing, step 1: the addressed decision wired onto the robot's duplex voice path, behind one per-robot setting
// that is off by default. The gate keeps the recent lines, reads "when did the robot last speak" from the one store
// attentive listening already has, bounds the judge call, and logs one line per decision with no words in it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { attentionStateFor, clearAttentionStates } from "@/lib/attentiveListening";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { createDuplexSession, type DuplexDeps, type GateResult, type TranscriptEvent } from "@/lib/duplexSession";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import type { AddressedJudge, JudgeContext } from "@/lib/robotAddressed";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";

const DEVICE = "addressed-test-robot";
const scope = `device:${DEVICE}`;
const A = 0.5;
const TV = 4.0;

function setDevice(key: string, value: unknown): void {
  const text = JSON.stringify(value);
  db.insert(settingsValues).values({ scope, key, value: text, setBy: null, hlc: "20261214T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: text } }).run();
  __resetSettingsCacheForTests();
}
function clearDevice(): void {
  db.delete(settingsValues).where(eq(settingsValues.scope, scope)).run();
  __resetSettingsCacheForTests();
}

let now = 1_000_000;
let logs: string[] = [];
let judged: JudgeContext[] = [];
const couldBe: AddressedJudge = async (ctx) => { judged.push(ctx); return { style: "conversation", could_be_for_me: "yes", name_use: "none" }; };
const gate = (judge: AddressedJudge = couldBe, judgeTimeoutMs = 200) =>
  makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], judge, now: () => now, log: (line) => logs.push(line), judgeTimeoutMs, personId: "person" });

beforeEach(() => { resetOfferStates(); now = 1_000_000; logs = []; judged = []; clearAttentionStates(); clearDevice(); });
afterEach(() => { clearAttentionStates(); clearDevice(); });

const down: AddressedJudge = async () => null as never; // the judge model is unavailable: only the rules can answer

describe("the addressed gate on the duplex path", () => {
  test("the setting is per robot and on by default", () => {
    const key = getRegistryKey(ROBOT_ADDRESSED_KEY);
    expect(key?.scope).toBe("device");
    expect(key?.default).toBe(true);
    expect(key?.selector).toBe("boolean");
  });

  test("off: nothing is decided, judged or logged", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, false);
    const g = gate();
    expect(g.on()).toBe(false);
    expect(await g.decide({ text: "What time is it?", directionRad: A })).toBeNull();
    expect(g.decideSync({ text: "What time is it?", directionRad: A })).toBeNull();
    expect(judged).toEqual([]);
    expect(logs).toEqual([]);
  });

  test("off: a reply leaves the attentive-listening store alone", () => {
    setDevice(ROBOT_ADDRESSED_KEY, false);
    const g = gate();
    g.robotReplying();
    g.robotReplied("Hello there.");
    expect(attentionStateFor(DEVICE).lastSpokeAt).toBeNull();
  });

  test("on: the name as address is answered, with one log line that holds no words", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    expect(g.on()).toBe(true);
    const decision = await g.decide({ text: "Reachy, what time is it in Lisbon?", directionRad: A });
    expect(decision?.verdict).toBe("answer");
    expect(decision?.reason).toBe("name_address");
    expect(judged).toEqual([]);
    expect(logs.length).toBe(1);
    expect(logs[0]).toMatch(/^\[robot-addressed\] verdict=answer reason=name_address chars=34 judged=false ms=\d+ cues=[a-z_,]+ offer=[a-z_]+ cue=[a-z,]+$/);
    expect(logs[0]).not.toContain("Lisbon");
  });

  test("on: a line with no name goes to the judge with the recent lines from that source, and earns an offer at most", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    await g.decide({ text: "Tonight on the evening news.", directionRad: TV });
    now += 2000;
    await g.decide({ text: "I can't find the remote.", directionRad: A });
    now += 2000;
    judged = [];
    const decision = await g.decide({ text: "What's the weather like tomorrow?", directionRad: A });
    expect(decision?.verdict).toBe("offer");
    expect(decision?.reason).toBe("judge_could_be");
    expect(judged.length).toBe(1);
    expect(judged[0]!.lines.map((l) => l.text)).toEqual(["I can't find the remote."]);
    expect(logs.at(-1)).toMatch(/verdict=offer reason=judge_could_be chars=\d+ judged=true ms=\d+ cues=[a-z_,]+ offer=[a-z_]+ cue=[a-z,]+$/);
  });

  test("follow-ups use the one attentive-listening store, and a dismissal closes the window", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    expect((await g.decide({ text: "Reachy, what's the capital of France?", directionRad: A }))?.verdict).toBe("answer");
    g.robotReplying();
    expect(attentionStateFor(DEVICE).lastSpokeAt).toBe(now);
    // The robot is still speaking: a line with no name is a follow-up.
    expect((await g.decide({ text: "Wait, say that again?", directionRad: A }))?.reason).toBe("follow_up");
    now += 1000;
    g.robotReplied("Paris.");
    const spokeAt = attentionStateFor(DEVICE).lastSpokeAt!;
    expect(spokeAt).toBeGreaterThanOrEqual(now);
    expect(attentionStateFor(DEVICE).lastPersonId).toBe("person");
    now = spokeAt + 3000;
    expect((await g.decide({ text: "And what about Spain?", directionRad: A }))?.reason).toBe("follow_up");
    // Same moment, but from the television's direction: not a follow-up.
    expect((await g.decide({ text: "Tonight on the evening news.", directionRad: TV }))?.verdict).not.toBe("answer");
    const bye = await g.decide({ text: "Thanks.", directionRad: A });
    expect(bye?.verdict).toBe("ignore");
    expect(bye?.reason).toBe("dismissal");
    expect(attentionStateFor(DEVICE).lastSpokeAt).toBeNull();
    expect((await g.decide({ text: "What about Italy?", directionRad: A }))?.verdict).toBe("offer");
  });

  // Owner report: a line said soon after the robot finished is judged by when the person STARTED speaking, not when the words were processed.
  test("a line started inside the window and judged later is still a follow-up", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate(down);
    await g.decide({ text: "Reachy, what time is it?", directionRad: A });
    g.robotReplying();
    g.robotReplied("It is Tuesday.");
    now += 6_000;                                              // the person starts speaking six seconds after the robot finished
    const spokeAt = now;
    now += 4_000;                                             // endpointing and transcription take four more seconds
    expect((await g.decide({ text: "And what day is it?", directionRad: A, saidAgoMs: now - spokeAt }))?.reason).toBe("follow_up");
  });

  test("a line started outside the window is not a follow-up however fast it was processed", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate(down);
    await g.decide({ text: "Reachy, what time is it?", directionRad: A });
    g.robotReplying();
    g.robotReplied("It is Tuesday.");
    now += 9_000;
    const spokeAt = now;
    now += 500;
    expect((await g.decide({ text: "And what day is it?", directionRad: A, saidAgoMs: now - spokeAt }))?.reason).not.toBe("follow_up");
  });

  test("the session hands the gate how long ago the speech began", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    let clock = 0;
    const seen: Array<number | undefined> = [];
    // Speech starts on the first 20 ms frame; the final words arrive on frame 299, 5.96 s later.
    const script: TranscriptEvent[][] = Array.from({ length: 299 }, () => []);
    script[0] = [{ type: "speechStart" }];
    script[298] = [{ type: "speechEnd" }, { type: "final", text: "And what day is it?" }];
    let at = 0;
    const deps = {
      transcribe: { push: (): TranscriptEvent[] => script[at++] ?? [] },
      reply: async function* () { yield "Tuesday."; },
      synthesize: () => new Int16Array(3200),
      now: () => clock,
      utteranceGate: (input: { saidAgoMs?: number }): GateResult => { seen.push(input.saidAgoMs); return "allow"; },
    } as unknown as DuplexDeps;
    const session = createDuplexSession(deps, () => {});
    for (let i = 0; i < 300; i += 1) { clock += 0.02; session.audio(new Int16Array(320).fill(4000)); session.tick(); await new Promise<void>((r) => setTimeout(r, 0)); }
    expect(seen.at(-1)).toBe(5_960); // the line was said six seconds before its words were processed
    session.close();
  });

  test("the follow-up window is the existing setting robot.follow_up.seconds", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    setDevice("robot.follow_up.seconds", 2);
    const g = gate();
    await g.decide({ text: "Reachy, tell me a joke.", directionRad: A });
    g.robotReplying();
    g.robotReplied("Ok.");
    now = attentionStateFor(DEVICE).lastSpokeAt! + 1000;
    expect((await g.decide({ text: "Another one?", directionRad: A }))?.reason).toBe("follow_up");
    g.robotReplying();
    g.robotReplied("Ok.");
    now = attentionStateFor(DEVICE).lastSpokeAt! + 3000;
    expect((await g.decide({ text: "Another one?", directionRad: A }))?.verdict).not.toBe("answer");
  });

  test("a judge that never answers is cut off: silence with no name, an offer with one", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const never: AddressedJudge = () => new Promise(() => {});
    const g = gate(never, 40);
    const started = Date.now();
    const quiet = await g.decide({ text: "What time is it?", directionRad: A });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(quiet?.verdict).toBe("ignore");
    expect(quiet?.reason).toBe("judge_failed");
    const named = await g.decide({ text: "Reachy is that right", directionRad: A });
    expect(named?.verdict).toBe("offer");
    expect(named?.reason).toBe("judge_failed_name");
  });

  test("the rules-only path never waits for a judge", () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    expect(g.decideSync({ text: "Hey Reachy, turn around.", directionRad: A })?.verdict).toBe("answer");
    expect(g.decideSync({ text: "Ask Reachy later.", directionRad: A })?.verdict).toBe("notice");
    expect(g.decideSync({ text: "What time is it?", directionRad: A })?.verdict).toBe("ignore");
    expect(g.decideSync({ text: "Reachy is that right", directionRad: A })?.verdict).toBe("offer");
    expect(judged).toEqual([]);
    expect(logs.length).toBe(4);
  });

  test("both duplex gates call it after the safety and TV pass, and the reply reports when the robot spoke", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "lib", "duplexDeps.ts"), "utf8");
    const sync = source.slice(source.indexOf("function utteranceGate"), source.indexOf("async function safetyFirstGate"));
    const asyncGate = source.slice(source.indexOf("async function safetyFirstGate"), source.indexOf("async function* reply"));
    expect(sync.indexOf("tvDirectionDropForTurn(")).toBeGreaterThan(-1);
    expect(sync.indexOf("addressed.decideSync(")).toBeGreaterThan(sync.indexOf("tvDirectionDropForTurn("));
    expect(asyncGate.indexOf("automaticTvDirectionDropForTurn(")).toBeGreaterThan(-1);
    expect(asyncGate.indexOf("addressed.decide(")).toBeGreaterThan(asyncGate.indexOf("automaticTvDirectionDropForTurn("));
    // The safety pass sets `learn`; a turn it took over never reaches the addressed decision.
    expect(sync).toContain("decision.learn");
    expect(asyncGate).toContain("decision.learn");
    const reply = source.slice(source.indexOf("async function* reply"));
    expect(reply).toContain("addressed.robotReplying()");
    expect(reply).toContain("addressed.robotReplied(");
  });
});

describe("the judge started on the edge partial (duplex speed, 2026-12-20)", () => {
  const line = "How tall is the Eiffel Tower?";

  test("a prefetch for the same words is the judge's answer at decide time, with one judge call in all", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    g.prefetch(line, A);
    const decision = await g.decide({ text: line, directionRad: A });
    expect(judged).toHaveLength(1);
    expect(decision?.judged).toBe(true);
  });

  test("different final words call the judge again and never use the old answer", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    g.prefetch(line, A);
    await g.decide({ text: "How tall is the Statue of Liberty?", directionRad: A });
    expect(judged.map((ctx) => ctx.text)).toEqual([line, "How tall is the Statue of Liberty?"]);
  });

  test("a prefetch with the setting off or the first line after a wake calls no judge", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, false);
    const g = gate();
    g.prefetch(line, A);
    expect(judged).toEqual([]);
    setDevice(ROBOT_ADDRESSED_KEY, true);
    g.woke();
    g.prefetch(line, A);
    expect(judged).toEqual([]);
  });

  test("the prefetched answer is used once: the next line is judged fresh", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    g.prefetch(line, A);
    await g.decide({ text: line, directionRad: A });
    await g.decide({ text: line, directionRad: A });
    expect(judged).toHaveLength(2);
  });
});

// REPLY-EXPECTED-01 (owner report 2026-12-25: the robot asked a question and did not listen for the answer).
describe("the robot asked a question", () => {
  const down: AddressedJudge = async () => null as never;      // the small judge model is unavailable: only the rule can answer
  const LONG = "well I think the blue one with the stripes would look much nicer on that shelf honestly";

  test("an opening line it said by itself: the first line after it is the answer, name or no name, however long", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate(down);
    g.robotReplying();
    g.robotReplied("A package came for you. Do you want me to read the note?");
    now += 9_000;                                               // past the 8 s follow-up window, inside the 15 s reply window
    const decision = await g.decide({ text: LONG, directionRad: A });
    expect(decision?.verdict).toBe("answer");
    expect(decision?.reason).toBe("reply_expected");
  });

  test("the same line after a statement is not taken as an answer", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate(down);
    g.robotReplying();
    g.robotReplied("A package came for you. It is by the door.");
    now += 9_000;
    expect((await g.decide({ text: LONG, directionRad: A }))?.verdict).not.toBe("answer");
  });

  test("the window starts when the robot reports the audio ended, not at the guessed end", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const late = gate(down);
    late.robotReplying();
    late.robotReplied("Do you want the long story?");
    now += 20_000;                                              // the voice was slow: the guessed end is long past
    late.robotPlayed();
    expect(attentionStateFor(DEVICE).lastSpokeAt).toBe(now);
    now += 12_000;
    expect((await late.decide({ text: LONG, directionRad: A }))?.reason).toBe("reply_expected");

    clearAttentionStates();
    const unheard = gate(down);
    unheard.robotReplying();
    unheard.robotReplied("Do you want the long story?");
    now += 32_000;                                              // no playback report: the window ran out on the guess
    expect((await unheard.decide({ text: LONG, directionRad: A }))?.verdict).not.toBe("answer");
  });

  test("a dismissal ends it, and a second line is no longer the answer", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate(down);
    g.robotReplying();
    g.robotReplied("Shall I go on?");
    now += 2_000;
    expect((await g.decide({ text: "never mind", directionRad: A }))?.verdict).toBe("ignore");
    const again = gate(down);
    again.robotReplying();
    again.robotReplied("Shall I go on?");
    now += 2_000;
    expect((await again.decide({ text: LONG, directionRad: A }))?.verdict).toBe("answer");
    now += 2_000;
    expect((await again.decide({ text: "and then the green one could go by the window over there maybe", directionRad: A }))?.reason).not.toBe("reply_expected");
  });
  test("after a wake, speech from another direction does not take the floor, and the waker's line still gets it", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    const front = Math.PI / 2; // where the wake word was said
    const tv = front + 0.6;   // a television about 35 degrees to the side
    g.woke(front);
    const fromTv = await g.decide({ text: "Tonight the council voted to close the old bridge for repairs", directionRad: tv });
    expect(fromTv).toMatchObject({ verdict: "ignore", reason: "source_unknown" });
    expect(judged).toEqual([]); // the television's words are never sent to the judge while the floor is held
    expect(await g.decide({ text: "what time is it", directionRad: front + 0.1 })).toMatchObject({ verdict: "answer", reason: "woke" });
  });

  test("a wake with no direction, or a line with none, keeps the old rule: the first line gets the floor", async () => {
    setDevice(ROBOT_ADDRESSED_KEY, true);
    const g = gate();
    g.woke();
    expect(await g.decide({ text: "what time is it", directionRad: 2.4 })).toMatchObject({ verdict: "answer", reason: "woke" });
    g.woke(Math.PI / 2);
    expect(await g.decide({ text: "what time is it" })).toMatchObject({ verdict: "answer", reason: "woke" });
  });
});
