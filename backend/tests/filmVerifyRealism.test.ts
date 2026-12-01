import { describe, expect, test } from "bun:test";
import type { FilmPlan } from "@/lib/films/plan";
import { REALISM_RULES, realismFor, musicProblem } from "@/lib/films/realismRules";
import { filmShotList, verdictLines, verifyFinishedFilm, faultsOf, type VerifyDeps, type VerifyReply } from "@/lib/films/verifyFinished";

const mk = (preset?: string, transitions: Array<"cut" | "fade"> = ["fade", "cut"]) => ({
  title: "T", summary: "s", cast: [{ name: "Willow", kind: "character" as const, locked: "x" }], music: "p", credits: [], title_card: false, credits_card: false, ...(preset ? { preset } : {}),
  shots: [
    { id: "a", subject_ids: [], framing: "wide", still: "x", motion: "m", seconds: 4 },
    { id: "b", subject_ids: [], framing: "wide", still: "x", motion: "m", seconds: 4, transition: transitions[0] },
    { id: "c", subject_ids: [], framing: "wide", still: "x", motion: "m", seconds: 4, transition: transitions[1] },
  ],
}) as unknown as FilmPlan;
const reply = (checks: VerifyReply["checks"], duration = 11.5): VerifyReply => ({ verdict: "pass", checks, file: { duration_s: duration } });
const deps = (result: unknown, sent: Record<string, unknown>[]): VerifyDeps => ({ remote: () => false, sleep: async () => {}, submit: async (input) => { sent.push(input); return { id: "j", state: "done", result }; }, job: async () => ({ id: "j", state: "done", result }) });

describe("realism rules: only what the type declares", () => {
  test("a doorbell film declares a still camera, 15 fps, no digital silence and a level step; drama declares no camera", () => {
    const door = realismFor(mk("doorbell-camera"));
    expect(door.fps).toBe(15); expect(door.realism.no_digital_silence).toBe(true); expect(door.realism.cut_level_step_db).toBeGreaterThan(0);
    expect(door.camera).toBe("still");
    expect(realismFor(mk("phone-capture")).camera).toBe("handheld"); expect(realismFor(mk("phone-capture")).fps).toBe(30);
    const drama = realismFor(mk("drama")); expect(drama.camera).toBeUndefined(); expect(drama.fps).toBeUndefined();
    expect(realismFor(mk("not-a-type"))).toEqual(realismFor(mk("drama")));
  });
  test("every profile id in the catalog has a rule row", () => {
    for (const id of ["talking-head", "phone-capture", "short-form-social", "doorbell-camera", "drama", "nature-film", "tv-commercial", "tv-cartoon"]) expect(REALISM_RULES[id]).toBeTruthy();
  });
  test("the Stack call carries the declared realism, each shot's camera and whether it joins by a hard cut", async () => {
    const sent: Record<string, unknown>[] = [];
    await verifyFinishedFilm({ path: "/x.mp4", plan: mk("doorbell-camera") }, deps(reply([]), sent));
    const expectArg = sent[0]!.expect as { realism: unknown; fps: number; shots: Array<{ camera?: string; join?: string }> };
    expect(expectArg.fps).toBe(15); expect(expectArg.realism).toBeTruthy();
    expect(expectArg.shots.map((s) => s.camera)).toEqual(["still", "still", "still"]);
    expect(expectArg.shots.map((s) => s.join)).toEqual([undefined, "blend", undefined]);
  });
  test("music against the policy: a captured type with no score is told if music was mixed", () => {
    expect(musicProblem(mk("doorbell-camera"), true)).toMatch(/no music|no score/i);
    expect(musicProblem(mk("doorbell-camera"), false)).toBeNull();
    expect(musicProblem(mk("drama"), true)).toBeNull();
  });
});

describe("realism lines on the film card", () => {
  const ids = ["a", "b", "c"]; const plan = mk("drama");
  const lines = (checks: VerifyReply["checks"]) => verdictLines(reply(checks), ids, plan);
  test("each failed check is one plain line with the time and what to do; passes and info say nothing", () => {
    expect(lines([{ check: "sound.digital_silence", status: "fail", at_s: 3.2, end_s: 4.6 }])[0]).toMatch(/silent.*3\.2.*4\.6/i);
    expect(lines([{ check: "sound.cut_step", status: "fail", at_s: 4, value: 15.2 }])[0]).toMatch(/15\.2 dB.*4/);
    expect(lines([{ check: "sound.loudness_target", status: "fail", value: -38 }])[0]).toMatch(/-38 LUFS/);
    expect(lines([{ check: "sound.true_peak", status: "fail", value: 1.2 }])[0]).toMatch(/clip/i);
    expect(lines([{ check: "picture.cut_times", status: "fail", at_s: 8 }])[0]).toMatch(/cut.*8/i);
    expect(lines([{ check: "picture.motion", status: "fail", shot_id: "b", value: 2 }])[0]).toMatch(/Shot 2/);
    expect(lines([{ check: "shape.fps", status: "fail", value: 24 }])[0]).toMatch(/frame rate/i);
    expect(lines([{ check: "sound.digital_silence", status: "pass" }, { check: "picture.motion", status: "pass", shot_id: "a" }, { check: "rhythm.lengths", status: "info", value: 0.5 }])).toEqual([]);
  });
  test("a rhythm note shows only when the spread is under the type's own minimum, and is never a repair fault", () => {
    const even = [{ check: "rhythm.lengths", status: "info", value: 0 }];
    expect(lines(even)[0]).toMatch(/same length/i);
    expect(faultsOf(reply(even), ids)).toEqual([]);
    expect(verdictLines(reply(even), ids, mk("doorbell-camera"))).toEqual([]);
  });
  test("realism failures never become repair faults", () => {
    expect(faultsOf(reply([{ check: "sound.digital_silence", status: "fail", at_s: 3 }, { check: "picture.motion", status: "fail", shot_id: "b" }]), ids)).toEqual([]);
  });
});
