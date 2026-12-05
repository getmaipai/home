// SPEECH-STYLE-02 (docs/design/companion-speech-style-2026-10-25.md sections 2, 4 and 5): the planner reads the companion's style.
import { beforeEach, describe, expect, test } from "bun:test";
import { __resetVoiceCueStateForTests, freshCueState, inlineBoundaries, isProtectedSentence, planVoiceCues, type CueInput, type CueState } from "@/lib/voiceCues";
import { __resetSpeechRuleCountsForTests, effectiveRate, resolveSpeechStyle, speechRuleCounts, type ResolvedSpeechStyle } from "@/lib/speechStyle";

const TAGS = ["laugh", "chuckle", "cough", "sigh", "clear throat", "gasp"];

const VALLEY = resolveSpeechStyle({
  rate: "lively",
  sounds: [
    { id: "like", weight: 6 }, { id: "you-know", weight: 2 }, { id: "oh-my-gosh", weight: 2 }, { id: "no-way", weight: 2 },
    { id: "totally", weight: 2 }, { id: "aw", weight: 1 }, { id: "yay", weight: 1 }, { id: "laugh", weight: 1 }, { id: "gasp", weight: 1 },
  ],
}, undefined) as ResolvedSpeechStyle;
const PROFESSOR = resolveSpeechStyle({ rate: "none" }, undefined) as ResolvedSpeechStyle;

function plan(over: Partial<CueInput> = {}) {
  return planVoiceCues({ text: "The garden needs more sun than the porch gets.", turnId: "t1", level: "natural", band: "adult", supportedTags: TAGS, roll: 0, inlineRoll: 0, style: VALLEY, state: freshCueState(), ...over });
}

/** Plays a whole reply sentence by sentence the way the speech route does, threading the state. */
function playReply(sentences: readonly string[], over: Partial<CueInput> = {}) {
  let state: CueState = freshCueState();
  return sentences.map((text) => {
    const result = plan({ ...over, text, state });
    state = result.state;
    return result;
  });
}

const LONG = "I went to the market this morning, and the bakery had a great loaf of bread waiting for me.";
const PROTECTED_FIXTURE = [
  "The meeting is at 3:30 on March 5, and we should bring the folder with the old notes.",
  "Mix two cups of flour, and then add the eggs one at a time while you stir.",
  "First, preheat the oven, and make sure the pan is clean before you start.",
  "It costs forty dollars, but the delivery takes about three days to arrive.",
  "Call Dr. Rivera, and tell the nurse that the appointment moved to Friday afternoon.",
  "Check https://example.com, and read the page about the garden before you plant anything.",
];

beforeEach(() => { __resetVoiceCueStateForTests(); __resetSpeechRuleCountsForTests(); });

describe("the gates outrank the style", () => {
  test("the professor style (rate none) speaks exactly as written, for every sentence, at the top master level", () => {
    for (const result of playReply([LONG, "That joke was honestly pretty funny.", "No way, that is so surprising.", PROTECTED_FIXTURE[0]!], { style: PROFESSOR })) {
      expect(result.inserted).toBeNull();
      expect(result.inline ?? null).toBeNull();
    }
    const texts = ["That joke was honestly pretty funny.", LONG];
    for (const text of texts) expect(plan({ text, style: PROFESSOR }).text).toBe(text);
  });

  test("master off is off, even for a lively companion", () => {
    for (const text of [LONG, "That joke was honestly pretty funny."]) expect(plan({ text, level: "off" }).text).toBe(text);
  });

  test("a child or a teen listener gets nothing, whatever the style", () => {
    for (const band of ["child", "teen"] as const) for (const text of [LONG, "That joke was honestly pretty funny."]) expect(plan({ band, text }).text).toBe(text);
  });

  test("a blocked line gets nothing", () => {
    expect(plan({ text: LONG, blocked: true }).text).toBe(LONG);
  });
});

describe("the master cap", () => {
  test("off is off, light caps a lively companion at light, natural lets it be lively", () => {
    expect(effectiveRate("off", "lively")).toBe("off");
    expect(effectiveRate("light", "lively")).toBe("light");
    expect(effectiveRate("light", "sparse")).toBe("sparse");
    expect(effectiveRate("natural", "lively")).toBe("lively");
    expect(effectiveRate("natural", "none")).toBe("none");
    expect(effectiveRate("light", undefined)).toBe("light");
  });

  test("the household rate for one companion replaces the companion's own, still under the master", () => {
    expect(resolveSpeechStyle({ rate: "lively" }, "sparse")?.rate).toBe("sparse");
    expect(resolveSpeechStyle({ rate: "lively" }, "default")?.rate).toBe("lively");
    expect(resolveSpeechStyle(undefined, "default")).toBeNull();
    expect(resolveSpeechStyle(undefined, undefined)).toBeNull();
    expect(resolveSpeechStyle(undefined, "natural")?.sounds.map((s) => s.id)).toEqual(["hmm", "well"]);
  });
});

describe("the rate is never exceeded", () => {
  const REPLY = Array.from({ length: 12 }, () => "That joke was honestly pretty funny, and I mean it.");

  test("lively places at most four edge sounds in one reply", () => {
    const placed = playReply(REPLY).filter((r) => r.inserted).length;
    expect(placed).toBeGreaterThan(1);
    expect(placed).toBeLessThanOrEqual(4);
  });

  test("a light master caps the same companion at one sound and no inline filler", () => {
    const results = playReply(REPLY, { level: "light" });
    expect(results.filter((r) => r.inserted).length).toBeLessThanOrEqual(1);
    expect(results.every((r) => !r.inline)).toBe(true);
  });

  test("a sparse companion places at most one sound in a reply", () => {
    const sparse = resolveSpeechStyle({ rate: "sparse", sounds: [{ id: "laugh", weight: 1 }, { id: "um", weight: 1 }] }, undefined)!;
    expect(playReply(REPLY, { style: sparse }).filter((r) => r.inserted).length).toBeLessThanOrEqual(1);
    expect(playReply(REPLY, { style: sparse }).every((r) => !r.inline)).toBe(true);
  });
});

describe("inline fillers", () => {
  test("a long sentence gets one filler right after a comma or a conjunction, never in the first or last two words", () => {
    const result = plan({ text: LONG });
    expect(result.inline).toBeTruthy();
    const words = result.text.split(/\s+/);
    const cut = result.text.indexOf(result.inline!);
    const at = result.text.slice(0, cut).trim().split(/\s+/).length;
    const added = result.inline!.split(/\s+/).length;
    expect(at).toBeGreaterThanOrEqual(3);
    expect(at).toBeLessThanOrEqual(words.length - added - 2);
    expect(/,$|^(and|but|so)$/i.test(words[at - 1]!)).toBe(true);
    expect(result.text.split(result.inline!).length - 1).toBe(1);
  });

  test("a short sentence (under eight words) never gets one", () => {
    expect(plan({ text: "I went home, and then slept." }).inline ?? null).toBeNull();
  });

  test("never two sentences in a row", () => {
    const flags = playReply([LONG, LONG, LONG, LONG, LONG, LONG]).map((r) => Boolean(r.inline));
    expect(flags.some(Boolean)).toBe(true);
    for (let i = 1; i < flags.length; i++) expect(flags[i] && flags[i - 1]).toBe(false);
  });

  test("a sentence that already holds the filler does not get a second one", () => {
    const text = "I like the market, and the bakery had a great loaf of bread waiting for me.";
    const style = resolveSpeechStyle({ rate: "lively", sounds: [{ id: "like", weight: 1 }] }, undefined)!;
    expect(plan({ text, style }).inline ?? null).toBeNull();
  });

  test("a fixture of numbers, dates, steps, titles and links never gets a filler anywhere", () => {
    for (const text of PROTECTED_FIXTURE) {
      expect(isProtectedSentence(text) || /Dr\./.test(text)).toBe(true);
      const result = plan({ text });
      if (isProtectedSentence(text)) expect(result.text).toBe(text);
      else expect(result.text).not.toMatch(/Dr\.,? (like|you know)|(like|you know), Rivera/);
    }
  });

  test("boundaries skip a title next to a name and the first and last two words", () => {
    const words = "We asked Dr. Rivera, and then the whole family joined us for lunch.".split(" ");
    const spots = inlineBoundaries(words);
    for (const p of spots) {
      expect(p).toBeGreaterThanOrEqual(3);
      expect(p).toBeLessThanOrEqual(words.length - 3);
      expect(/^(dr)\.?,?$/i.test(words[p - 1]!)).toBe(false);
      expect(/^(dr)\.?,?$/i.test(words[p]!)).toBe(false);
    }
  });
});

describe("sounds by situation", () => {
  test("a surprise gets the companion's interjection, and the counter counts it", () => {
    const result = plan({ text: "Wow, that is really unexpected news about the garden." });
    expect(result.inserted).not.toBeNull();
    expect(speechRuleCounts()["speech.on.surprise"]).toBe(1);
  });

  test("agreement fires its rule, adds the companion's agreement word and counts the hit", () => {
    const style = resolveSpeechStyle({ rate: "lively", sounds: [{ id: "totally", weight: 1 }] }, undefined)!;
    const result = plan({ text: "You're right about the garden needing more sun.", style });
    expect(result.text).toBe("You're right about the garden needing more sun. Totally.");
    expect(speechRuleCounts()["speech.on.agreement"]).toBe(1);
  });

  test("excitement fires its rule and counts the hit", () => {
    const style = resolveSpeechStyle({ rate: "lively", sounds: [{ id: "yay", weight: 1 }] }, undefined)!;
    expect(plan({ text: "That is great news for the whole family.", style }).text).toBe("That is great news for the whole family. Yay!");
    expect(speechRuleCounts()["speech.on.excitement"]).toBe(1);
  });

  test("sympathy fires its rule and counts the hit", () => {
    const style = resolveSpeechStyle({ rate: "lively", sounds: [{ id: "aw", weight: 1 }] }, undefined)!;
    const result = plan({ text: "That sounds really hard for everyone involved.", style });
    expect(result.text.startsWith("Aw, that sounds")).toBe(true);
    expect(speechRuleCounts()["speech.on.sympathy"]).toBe(1);
  });

  test("a tag the engine does not advertise is never placed", () => {
    const style = resolveSpeechStyle({ rate: "lively", sounds: [{ id: "laugh", weight: 1 }] }, undefined)!;
    expect(plan({ text: "That joke was honestly pretty funny.", style, supportedTags: [] }).text).toBe("That joke was honestly pretty funny.");
  });

  test("a start filler from the companion's own list opens the reply", () => {
    const style = resolveSpeechStyle({ rate: "lively", sounds: [{ id: "um", weight: 1 }] }, undefined)!;
    expect(plan({ text: "The garden needs more sun than the porch gets.", style }).text).toBe("Um, the garden needs more sun than the porch gets.");
  });

  test("a missing style changes nothing: the household presets behave as before", () => {
    const withStyle = plan({ style: undefined, text: "That joke was honestly pretty funny.", level: "light" });
    expect(withStyle.text).toBe("That joke was honestly pretty funny. [laugh]");
  });
});
