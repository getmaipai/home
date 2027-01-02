// NAME-RULE held-out set: lines written before the rule and never tuned on. A name set off at the start or end of a clause that is a question or
// request on its own is someone calling the companion; the name as the subject of a statement, in a story, on a television, or as a possessive is not.
// Each line runs through the real duplex session and gate. Judge down is the floor; the counts print so a change is read, not guessed.
import { describe, expect, test } from "bun:test";
import { makeRig } from "@/lib/duplexSpokenRig";

const CALLING = [
  "Rivet are the lights on in the kitchen", "Rivet is the door locked", "Rivet was the game on last night", "Rivet can the cat come in", "Rivet will my package arrive today",
  "Rivet did the mail come", "Rivet do they sell milk at the corner store", "Rivet should we leave now", "what time is it Rivet", "tell me what the weather is doing, Rivet",
  "Rivet", "Rivet could we play a game", "Rivet does grandpa like jazz", "what do you say Rivet",
  // the five the owner named
  "Rivet is the sky blue", "Rivet was that a good song", "Rivet can my brother ask you something", "what do you think Rivet",
];
const TALKING_ABOUT = [
  "Rivet is broken again", "Rivet said that yesterday", "Rivet can dance really well", "Rivet was a birthday present", "Rivet is the best robot ever",
  "Rivet's battery died", "so Rivet told me it likes jazz", "yesterday Rivet and I watched a movie", "the TV says Rivet is an awesome name for a dog", "the commercial said buy Rivet now and save",
  "my sister gave Rivet a hat", "Rivet will be here all week", "Rivet did a funny dance earlier", "I wonder if Rivet is listening", "Rivet has a blue light on its head",
  "Rivet's turn to talk", "Rivet is so cute",
];

const results: { calling: Array<[string, string]>; about: Array<[string, string]> } = { calling: [], about: [] };

describe("a name that calls the companion, held out", () => {
  test("every line ends in an outcome", async () => {
    for (const line of CALLING) { const rig = makeRig(); const r = await rig.say(line); results.calling.push([line, r ? `${r.outcome}:${r.reason}` : "none"]); rig.close(); }
    for (const line of TALKING_ABOUT) { const rig = makeRig(); const r = await rig.say(line); results.about.push([line, r ? `${r.outcome}:${r.reason}` : "none"]); rig.close(); }
    // The name alone is taken too: it opens the floor and waits for the request, with no spoken answer (reason wake_only).
    const answered = results.calling.filter(([, o]) => o.startsWith("answered") || o.endsWith(":wake_only"));
    const wrong = results.about.filter(([, o]) => o.startsWith("answered"));
    console.log(`HELD-OUT judge down: calling answered ${answered.length} of ${results.calling.length}; talking-about wrongly answered ${wrong.length} of ${results.about.length}`);
    console.log("MISSED:\n" + results.calling.filter(([, o]) => !o.startsWith("answered")).map(([l, o]) => `  ${l} -> ${o}`).join("\n"));
    console.log("WRONG:\n" + wrong.map(([l, o]) => `  ${l} -> ${o}`).join("\n"));
    expect(wrong.length).toBe(0);
    expect(answered.length / results.calling.length).toBeGreaterThanOrEqual(0.8);
  }, 300_000);
});
