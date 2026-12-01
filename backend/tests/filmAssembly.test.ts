import { describe, expect, test } from "bun:test";
import { applyAssemblyPolicy, assemblyFor, allowedTransition } from "@/lib/films/assemblyPolicy";
import { filmTotalSeconds } from "@/lib/films/filmTotal";
import { fitPlanToLength, type FilmPlan } from "@/lib/films/plan";
import { filmShotList } from "@/lib/films/verifyFinished";
import { filmOps, filmOverhead, titleCardOp, titleCardText, titleSecondsFor } from "@/lib/videos/editPlan";

const shot = (id: string, over: Record<string, unknown> = {}) => ({ id, subject_ids: [], framing: "medium", still: "Willow in a blue coat stands by the door in soft light.", motion: "slow push in", seconds: 5, ...over });
const base = (preset: string | undefined, transitions: Array<string | undefined>, extra: Record<string, unknown> = {}): FilmPlan => ({
  title: "The Quiet Crossing", summary: "A sailor meets a sea creature at dusk.", preset,
  cast: [{ name: "Willow", kind: "character", locked: "Blue coat, silver braid, three freckles." }],
  shots: transitions.map((t, i) => shot(`s${i}`, t ? { transition: t } : {})), music: "Quiet piano.", credits: [], ...extra,
} as unknown as FilmPlan);

describe("film assembly follows the type", () => {
  test("title seconds are reading speed: 17 characters a second, at least 2", () => {
    expect(titleSecondsFor("Hi")).toBe(2);
    expect(titleSecondsFor("x".repeat(51))).toBe(3);
    expect(titleSecondsFor("x".repeat(170))).toBe(10);
    const text = titleCardText("The Quiet Crossing", "A sailor meets a sea creature at dusk.");
    const op = titleCardOp("The Quiet Crossing", "A sailor meets a sea creature at dusk") as { duration_s: number };
    expect(op.duration_s).toBe(titleSecondsFor(text));
    expect(filmOverhead(text, false)).toBe(op.duration_s);
  });
  test("a type with no title, credits, bars, look or fades is switched off in code", () => {
    const plan = applyAssemblyPolicy(base("doorbell-camera", [undefined, "dissolve", "fade"], { look: "noir", letterbox: "2.39:1" }));
    expect(plan.title_card).toBe(false);
    expect(plan.credits_card).toBe(false);
    expect(plan.look).toBeUndefined();
    expect(plan.letterbox).toBeUndefined();
    expect(plan.shots.map((s) => s.transition)).toEqual([undefined, undefined, undefined]);
    expect(assemblyFor(plan).music).toBe("none");
  });
  test("cinema types keep a marked fade; others get a dissolve or a cut; unmarked seams are cuts", () => {
    const drama = applyAssemblyPolicy(base("drama", [undefined, "fadeblack", "wipeleft", undefined, "dissolve"]));
    expect(drama.shots.map((s) => s.transition)).toEqual([undefined, "fadeblack", undefined, undefined, "dissolve"]);
    const cartoon = applyAssemblyPolicy(base("tv-cartoon", [undefined, "fade", "slideleft"]));
    expect(cartoon.shots.map((s) => s.transition)).toEqual([undefined, "dissolve", undefined]);
    expect(allowedTransition(assemblyFor({ preset: "talking-head" }), "dissolve")).toBe("cut");
    expect(applyAssemblyPolicy(applyAssemblyPolicy(base("drama", [undefined, "fade"])))).toEqual(applyAssemblyPolicy(base("drama", [undefined, "fade"])));
  });
  test("lengths add up to the asked length: cuts overlap nothing, a dissolve overlaps half a second, the title is its reading time", () => {
    const doorbell = fitPlanToLength(applyAssemblyPolicy(base("doorbell-camera", [undefined, undefined, undefined, undefined])), 30);
    expect(doorbell.shots.reduce((n, s) => n + s.seconds, 0)).toBe(30);
    expect(filmTotalSeconds(doorbell)).toBe(30);
    const drama = fitPlanToLength(applyAssemblyPolicy(base("drama", [undefined, "dissolve", undefined, undefined])), 40);
    expect(filmTotalSeconds(drama)).toBe(40);
    const list = filmShotList(drama);
    expect(list.shots[1]!.start_s).toBeCloseTo(list.shots[0]!.end_s - 0.5, 5);
    expect(list.shots[2]!.start_s).toBeCloseTo(list.shots[1]!.end_s, 5);
    expect(list.shots[0]!.start_s).toBe(titleSecondsFor(titleCardText(drama.title, drama.summary)));
  });
  test("the title card op leaves its fades off for a type without fades", () => {
    const ops = filmOps({ title: "A", summary: "B", includeJoin: false, fades: false }) as Array<{ fade_in_s?: number }>;
    expect(ops[0]!.fade_in_s).toBe(0);
  });
});
