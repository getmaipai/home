// Talk timing, step 1: the small closed rules of the addressed decision, one case per rule and per edge the script does not hold.
import { describe, expect, test } from "bun:test";
import { decideByRules, decideFromJudge, isDismissal, judgeContextFor, nameUse, nameVariants, type AddressedInput } from "@/lib/robotAddressed";

const NAMES = ["Reachy"];
const base: AddressedInput = { text: "", names: NAMES, nowMs: 100_000, recent: [], lastSpokeAtMs: null, followUpMs: 8000 };

describe("the robot's name", () => {
  test("mis-hearings count, and a two-word name is known by its first word", () => {
    expect(nameVariants(["Reachy Mini"])).toContain("reachy");
    expect(nameVariants(["Reachy Mini"], "Hey Richie.")).toContain("richie");
    expect(nameVariants(["Bolt"])).toEqual(["bolt"]);
    expect(nameUse("Bolt, what time is it?", ["Bolt"])).toBe("address");
  });

  test("a possessive is the robot talked about, with a straight or a curly apostrophe", () => {
    expect(nameUse("Reachy's battery is low.", NAMES)).toBe("about");
    expect(nameUse("Reachy’s head is stuck again.", NAMES)).toBe("about");
    expect(nameUse("Is that Richie's charger?", NAMES)).toBe("about");
    expect(decideByRules({ ...base, text: "Reachy's being weird.", lastSpokeAtMs: 99_000 })).toEqual({ verdict: "notice", reason: "name_about" });
  });

  test("no name is none, whatever the line says", () => {
    expect(nameUse("What time is it?", NAMES)).toBe("none");
    expect(nameUse("I can reach it from here.", NAMES)).toBe("none");
  });
});

describe("dismissals", () => {
  test("matched whole, with either apostrophe, never inside a sentence", () => {
    expect(isDismissal("That's all.", NAMES)).toBe(true);
    expect(isDismissal("That’s all, Reachy.", NAMES)).toBe(true);
    expect(isDismissal("I’m good.", NAMES)).toBe(true);
    expect(isDismissal("Thanks for the pasta.", NAMES)).toBe(false);
    expect(isDismissal("Never mind what he said, what time is it?", NAMES)).toBe(false);
  });

  test("outside the follow-up window a dismissal closes nothing", () => {
    expect(decideByRules({ ...base, text: "Never mind." })).toBeNull();
    expect(decideByRules({ ...base, text: "Never mind.", lastSpokeAtMs: 99_000 })).toEqual({ verdict: "ignore", reason: "dismissal", closeWindow: true });
  });
});

describe("the judge's reading", () => {
  test("a face at the voice's direction outweighs a broadcast style, and still earns an offer at most", () => {
    const reading = { style: "broadcast", could_be_for_me: "yes", name_use: "none" } as const;
    expect(decideFromJudge({ ...base, text: "What's next?" }, reading).verdict).toBe("ignore");
    expect(decideFromJudge({ ...base, text: "What's next?", faceAtVoice: true }, reading).verdict).toBe("offer");
  });

  test("the judge cannot invent a name: to or about with no name heard changes nothing", () => {
    const reading = { style: "conversation", could_be_for_me: "yes", name_use: "to" } as const;
    expect(decideFromJudge({ ...base, text: "What time is it?" }, reading)).toEqual({ verdict: "offer", reason: "judge_could_be", judged: true });
  });

  test("unreadable output is a failed judge", () => {
    const bad = { style: "chat", could_be_for_me: "yes", name_use: "none" } as never;
    expect(decideFromJudge({ ...base, text: "What time is it?" }, bad).reason).toBe("judge_failed");
  });

  test("the context holds the last 30 seconds from the same source, and the robot's own replies", () => {
    const ctx = judgeContextFor({ ...base, text: "And then?", directionRad: 0.5, recent: [
      { role: "heard", text: "too old", atMs: 60_000, directionRad: 0.5 },
      { role: "heard", text: "from the tv", atMs: 90_000, directionRad: 4 },
      { role: "heard", text: "same person", atMs: 95_000, directionRad: 0.6 },
      { role: "robot", text: "a reply", atMs: 97_000 },
    ] });
    expect(ctx.lines).toEqual([{ role: "heard", text: "same person", secondsAgo: 5 }, { role: "robot", text: "a reply", secondsAgo: 3 }]);
    expect(ctx.nameHeard).toBe(false);
    // The judge is told what was heard for the name, so "Ritchie can you hear me" reads as the robot's name.
    expect(judgeContextFor({ ...base, text: "Ritchie can you hear me" }).names).toContain("ritchie");
    expect(ctx.names).toContain("reachy");
  });
});
