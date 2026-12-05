import { describe, expect, test } from "bun:test";
import { planFilm } from "./plan";

describe("long talking head lines", () => {
  test("a 22 word sentence spans consecutive shots with matching word timing", async () => {
    const sentence = "Today I want to explain how a small daily habit can make your mornings calmer and easier to manage.";
    const words = sentence.split(/\s+/).length;
    const plan = {
      title: "A calmer morning", summary: "A creator explains a morning habit.", music: "soft piano", preset: "talking-head", credits: [],
      cast: [{ name: "Maya", kind: "character", locked: "Maya in a blue shirt", reveal_last: false }],
      shots: [0, 1].map((n) => ({ id: `shot-${n}`, subject_ids: [], framing: "medium close-up", still: `Maya speaks to camera in a blue shirt. Shot ${n}.`, motion: "slow push in", seconds: n === 0 ? 4 : 3, line: n === 0 ? sentence.split(" ").slice(0, 10).join(" ") : sentence.split(" ").slice(10).join(" ") })),
    };
    const result = await planFilm({ idea: "A talking-head video of Maya speaking about mornings." }, async () => ({ ok: true, text: JSON.stringify(plan) }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.shots.length).toBeGreaterThanOrEqual(2);
    const spoken = result.plan.shots.filter((shot) => !!shot.line);
    expect(spoken.length).toBeGreaterThanOrEqual(2);
    expect(spoken[0]!.framing).toBe(spoken[1]!.framing);
    expect(spoken.reduce((sum, shot) => sum + shot.line!.split(/\s+/).length, 0)).toBe(words);
    expect(spoken.reduce((sum, shot) => sum + shot.seconds, 0)).toBeGreaterThanOrEqual(Math.ceil(words * 0.4) - 1);
  });
});
