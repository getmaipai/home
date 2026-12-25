// TURN-LINE-01 bench: 120 synthetic spoken turns through the real duplex session and the real addressed gate (the judge unavailable, so only the rules
// decide: the floor a slow or down model leaves). Fake STT, reply and voice; everything between is real. Writes the outcome distribution.
// Run: bun test ./src/lib/duplexOutcomeBench.test.ts   (set CORE_ANSWERING_REPORT=<path> to also write the table).
import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { makeRig } from "@/lib/duplexSpokenRig";
import type { TurnRecord } from "@/lib/duplexTurnLine";

const NAME = "Rivet";

/** [group, line]. A group is what the line is, so the table says which kinds of line are lost. */
export const CORPUS: Array<[string, string]> = [
  // The name said TO the robot, in the shapes people use.
  ...["Rivet, what time is it?", "hey Rivet what's the weather like", "Rivet", "Rivet can you tell me a joke", "can you tell me a joke Rivet", "what's the capital of France, Rivet?", "Rivet do you know what day it is", "ok Rivet, play some music", "Rivet is it going to rain today", "hi Rivet how are you", "tell me a story Rivet", "Rivet will you sing a song", "Rivet what is two plus two", "so Rivet, what do you think about that", "good morning Rivet", "thanks Rivet", "Rivet are you awake", "Rivet, are you there", "hey Rivet, do you like pizza", "what do you think Rivet", "Rivet tell me something funny", "Rivet did you hear that", "Rivet you're so smart", "Rivet look at this", "I love you Rivet", "Rivet, my grandma wants to meet you", "Rivet say hi to my cousin", "Rivet's turn to talk, what's your favorite color", "Rivet what should we have for dinner", "Rivet how old are you", "come here Rivet", "Rivet can my brother ask you something", "Rivet is the sky blue", "Rivet was that a good song", "hey Rivet what did I just say", "Rivet does it snow in Texas", "Rivet could you turn it down a little", "Rivet would you tell my dad a joke", "Rivet have you seen my keys", "Rivet should I wear a coat"].map((l): [string, string] => ["name-to", l]),
  // The name said ABOUT the robot, to someone else.
  ...["I told Rivet to dance", "Rivet is so cute", "Rivet keeps looking at me", "look at Rivet go", "did you hear what Rivet said", "ask Rivet what time it is", "Rivet's eyes are blue", "I got Rivet for my birthday", "Rivet was talking earlier", "Grandma loves Rivet", "my brother named Rivet", "isn't Rivet adorable", "we bought Rivet last year", "he is like Rivet", "Rivet thinks it's funny", "I think Rivet likes you", "show Rivet to Grandpa", "what does Rivet do", "Rivet seems tired", "tell Rivet goodnight for me", "she wants to see Rivet", "Rivet always does that", "the robot Rivet is cool", "Rivet really likes music", "can you believe Rivet said that"].map((l): [string, string] => ["name-about", l]),
  // No name, talking to someone else in the room.
  ...["pass the salt please", "did you finish your homework", "what time is dinner", "I think we should leave at five", "can you hand me that", "who left the door open", "that movie was so long", "are we going to the park later", "turn the heat down a bit", "where did I put my phone", "I'm so tired today", "did you call your mother", "let's go to the lake this weekend", "mom said we can stay up", "the game starts at eight"].map((l): [string, string] => ["chatter", l]),
  // No name, right after the robot spoke: a follow-up to it. The harness answers one name line first.
  ...["and what about tomorrow", "why is that", "really", "tell me more", "can you say that again", "okay thanks", "how far is that", "what else", "is that true", "do it again"].map((l): [string, string] => ["follow-up", l]),
];

const results: Array<{ group: string; record: TurnRecord | null }> = [];

beforeAll(async () => {
  for (const [group, line] of CORPUS) {
    const rig = makeRig();
    if (group === "follow-up") await rig.say(`${NAME} what is the tallest tree`);
    results.push({ group, record: await rig.say(line) });
    rig.close();
  }
}, 180_000);

describe("outcome distribution over spoken turns", () => {
  test("every turn ends in exactly one recorded outcome", () => {
    expect(results.length).toBe(CORPUS.length);
    expect(results.filter((r) => r.record === null)).toEqual([]);
  });

  test("the distribution, by kind of line", () => {
    const rows: string[] = [];
    const groups = [...new Set(results.map((r) => r.group))];
    for (const g of groups) {
      const mine = results.filter((r) => r.group === g);
      const tally = new Map<string, number>();
      for (const r of mine) { const k = `${r.record!.outcome}:${r.record!.reason}`; tally.set(k, (tally.get(k) ?? 0) + 1); }
      rows.push(`${g} (${mine.length}): ` + [...tally].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}=${n}`).join(", "));
    }
    const lost = CORPUS.map(([g, l], i) => ({ g, l, r: results[i]!.record })).filter((x) => (x.g === "name-to" || x.g === "follow-up") && x.r!.outcome !== "answered");
    rows.push("", "Addressed but not answered:", ...lost.map((x) => `  [${x.g}] ${x.l} -> ${x.r!.outcome}:${x.r!.reason}`));
    const wrong = CORPUS.map(([g, l], i) => ({ g, l, r: results[i]!.record })).filter((x) => (x.g === "name-about" || x.g === "chatter") && x.r!.outcome === "answered");
    rows.push("", "Answered but not addressed:", ...wrong.map((x) => `  [${x.g}] ${x.l} -> ${x.r!.reason}`));
    const text = rows.join("\n");
    console.log(text);
    if (process.env.CORE_ANSWERING_REPORT) { mkdirSync(dirname(process.env.CORE_ANSWERING_REPORT), { recursive: true }); writeFileSync(process.env.CORE_ANSWERING_REPORT, text + "\n"); }
    const nameTo = results.filter((r) => r.group === "name-to");
    expect(nameTo.filter((r) => r.record!.outcome === "answered").length / nameTo.length).toBeGreaterThanOrEqual(0.85); // 24 of 40 before NAME-TO, 35 of 40 after
    expect(wrong.length).toBe(0); // nothing about the robot or to someone else is answered
  });
});
