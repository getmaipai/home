import { describe, expect, test } from "bun:test";
import { cutRhythm } from "@/lib/films/cutRhythm";
import { applyAssemblyPolicy } from "@/lib/films/assemblyPolicy";
import { fitPlanToLength, type FilmPlan } from "@/lib/films/plan";
import { SEAM_SECONDS } from "@/lib/videos/editPlan";

const silent = (n: number) => Array.from({ length: n }, () => ({ words: 0 }));
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const triple = (a: number[]) => a.some((_, i) => i >= 2 && a[i] === a[i - 1] && a[i] === a[i - 2]);

describe("cut rhythm", () => {
  test("lengths add up to the asked content plus every blended seam, whole seconds, inside 3 to 10", () => {
    for (const [content, n, blended] of [[30, 6, 0], [40, 7, 2], [24, 4, 1], [60, 10, 3]] as const) {
      const out = cutRhythm({ content, shots: silent(n), blended });
      expect(sum(out)).toBe(Math.round(content + SEAM_SECONDS * blended));
      for (const s of out) { expect(Number.isInteger(s)).toBe(true); expect(s).toBeGreaterThanOrEqual(3); expect(s).toBeLessThanOrEqual(10); }
    }
  });
  test("one anchor shot at 1.5 to 2 times the average, one short shot about half, never first or last, no three equal in a row", () => {
    const out = cutRhythm({ content: 48, shots: silent(8), blended: 0 });
    const avg = sum(out) / out.length;
    const anchor = Math.max(...out), short = Math.min(...out);
    expect(anchor).toBeGreaterThanOrEqual(Math.floor(avg * 1.5));
    expect(anchor).toBeLessThanOrEqual(Math.ceil(avg * 2));
    expect(short).toBeLessThanOrEqual(Math.ceil(avg * 0.6));
    const at = out.indexOf(short);
    expect(at).toBeGreaterThan(0); expect(at).toBeLessThan(out.length - 1);
    expect(triple(out)).toBe(false);
  });
  test("a shot with a line keeps room for it (0.4 s a word) and is the anchor; the short shot is a silent one", () => {
    const shots = [{ words: 0 }, { words: 0 }, { words: 14 }, { words: 0 }, { words: 6 }, { words: 0 }];
    const out = cutRhythm({ content: 36, shots, blended: 0 });
    expect(out[2]!).toBeGreaterThanOrEqual(Math.ceil(14 * 0.4));
    expect(out[4]!).toBeGreaterThanOrEqual(Math.ceil(6 * 0.4));
    expect(out[2]).toBe(Math.max(...out));
    const short = Math.min(...out);
    expect(shots[out.indexOf(short)]!.words).toBe(0);
    expect(sum(out)).toBe(36);
  });
  test("two shots, or too little room, split evenly", () => {
    expect(cutRhythm({ content: 10, shots: silent(2), blended: 0 })).toEqual([5, 5]);
    expect(sum(cutRhythm({ content: 9, shots: silent(3), blended: 0 }))).toBe(9);
  });
  test("fitPlanToLength uses the rhythm and still adds up to the asked length", () => {
    const shot = (i: number) => ({ id: `s${i}`, subject_ids: [], framing: "medium", still: "Willow in a blue coat stands by the door in soft light.", motion: "slow push in", seconds: 6 });
    const plan = applyAssemblyPolicy({ title: "Door", summary: "A door.", preset: "doorbell-camera", cast: [{ name: "Willow", kind: "character", locked: "Blue coat, silver braid." }], shots: Array.from({ length: 6 }, (_, i) => shot(i)), music: "m", credits: [] } as unknown as FilmPlan);
    const fitted = fitPlanToLength(plan, 40);
    const seconds = fitted.shots.map((s) => s.seconds);
    expect(sum(seconds)).toBe(40);
    expect(new Set(seconds).size).toBeGreaterThan(1);
    expect(triple(seconds)).toBe(false);
  });
});
