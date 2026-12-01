import { beforeEach, describe, expect, test } from "bun:test";
import { __setFilmPlanCompleterForTests, __setFilmPlanRetryDelayForTests, FILM_MOTION_RULES, FILM_PLAN_PROMPT, planFilm, planLint, type FilmPlan } from "@/lib/films/plan";

const shot = (id: string, over: Record<string, unknown> = {}) => ({ id, subject_ids: [], framing: "medium close-up", still: "Willow in a blue coat stands by the door in soft light.", motion: "she turns the key over", seconds: 5, ...over });
const plan = (preset: string, shots: Array<Record<string, unknown>>): FilmPlan => ({
  title: "Door", summary: "A door.", preset, cast: [{ name: "Willow", kind: "character", locked: "Blue coat, silver braid, three freckles." }, { name: "Porch", kind: "place", locked: "A wooden porch with a green door." }],
  shots: shots.map((over, i) => shot(`s${i}`, over)), music: "Quiet piano.", credits: [],
} as unknown as FilmPlan);
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

beforeEach(() => { __setFilmPlanCompleterForTests(null); __setFilmPlanRetryDelayForTests(1); });

describe("plan lint", () => {
  test("blocks a line that cannot fit its shot (0.4 s a word)", () => {
    const lint = planLint(plan("drama", [{}, { seconds: 3, line: words(10) }]));
    expect(lint.blocking.join(" ")).toMatch(/shot 2.*10 words.*3 seconds/i);
    expect(planLint(plan("drama", [{}, { seconds: 5, line: words(10) }])).blocking).toEqual([]);
  });
  test("blocks a transition the type does not allow, never the first shot's, and lets a cinema type fade", () => {
    expect(planLint(plan("talking-head", [{}, { transition: "dissolve" }])).blocking.join(" ")).toMatch(/shot 2.*dissolve.*talking-head/i);
    expect(planLint(plan("drama", [{}, { transition: "wipeleft" }])).blocking.join(" ")).toMatch(/wipeleft/);
    expect(planLint(plan("drama", [{ transition: "wipeleft" }, { transition: "fade" }, {}])).blocking).toEqual([]);
  });
  test("the rest are notes, not blocks", () => {
    const lint = planLint(plan("drama", [{ framing: "medium", location: "Porch" }, { line: words(10), seconds: 6 }, { framing: "wide shot", line: words(3) }]));
    expect(lint.blocking).toEqual([]);
    expect(lint.notes.join(" ")).toMatch(/location Porch.*wide/i);
    expect(lint.notes.join(" ")).toMatch(/shot 2.*8 words/i);
    expect(lint.notes.join(" ")).toMatch(/shot 3.*wide/i);
  });
  test("a narrator's line is voice over and is not held to the on-camera rules", () => {
    const lint = planLint(plan("drama", [{ framing: "wide shot" }, { lines: [{ speaker: "Narration", text: words(10) }], seconds: 6 }]));
    expect(lint.notes).toEqual([]);
  });
  test("a blocking problem goes back to the planner as error text, once, and the repaired plan is used", async () => {
    const bad = plan("drama", [{}, { seconds: 3, line: words(10) }]);
    const good = plan("drama", [{}, { seconds: 5, line: words(10) }]);
    const sent: string[] = [];
    let calls = 0;
    __setFilmPlanCompleterForTests(async (messages) => { calls++; sent.push(messages[0]!.content); return { ok: true, text: JSON.stringify(calls === 1 ? bad : good) }; });
    const result = await planFilm({ idea: "A porch" });
    expect(result.ok).toBe(true);
    expect(calls).toBe(2);
    expect(sent[1]).toMatch(/Repair the plan.*10 words/);
  });
});

describe("planner motion, air and performance rules", () => {
  test("a second rules block with its own cap carries the motion, air and performance rules", () => {
    expect(FILM_PLAN_PROMPT).toContain(FILM_MOTION_RULES);
    expect(FILM_MOTION_RULES.length).toBeLessThan(1500);
    for (const phrase of ["only what changes", "one air element", "one background element", "8 words or fewer", "settled frame", "listener"]) expect(FILM_MOTION_RULES).toContain(phrase);
    expect(FILM_PLAN_PROMPT).not.toContain("with speed and duration");
    expect(FILM_PLAN_PROMPT).toContain("air_and_background");
  });
});

import { explicitFilmType } from "@/lib/films/plan";
describe("the video type follows what the brief names (B1.1)", () => {
  test("a brief that names a type gets that type, whatever the planner model chose", () => {
    const cases: Array<[string, string | null]> = [
      ["A creator looks into the camera and reviews a coffee grinder", "talking-head"],
      ["a talking head video about sourdough", "talking-head"],
      ["A delivery person leaves a parcel, seen from the doorbell camera", "doorbell-camera"],
      ["Shot on a phone: kids at the beach, handheld", "phone-capture"],
      ["A nature documentary about herons with a narrator", "nature-film"],
      ["A TV commercial for a toaster", "tv-commercial"],
      ["A TV cartoon about a dog", "tv-cartoon"],
      ["A vertical TikTok about a latte", "short-form-social"],
      ["Two people in a kitchen, one hands the other an old key", null],
    ];
    for (const [idea, id] of cases) expect(explicitFilmType(idea), idea).toBe(id);
  });
  test("a talking-head brief comes out as talking-head even when the model says drama, and the planner is told the type", async () => {
    const sent: string[] = [];
    __setFilmPlanCompleterForTests(async (messages) => { sent.push(messages[1]!.content); return { ok: true, text: JSON.stringify(plan("drama", [{}, {}])) }; });
    const result = await planFilm({ idea: "A creator looks into the camera and reviews a coffee grinder in three sentences" });
    expect(result).toMatchObject({ ok: true, plan: { preset: "talking-head", title_card: false, credits_card: false } });
    expect(sent[0]).toContain('"film_type":"talking-head"');
  });
  test("a brief with no named type keeps the model's pick", async () => {
    __setFilmPlanCompleterForTests(async () => ({ ok: true, text: JSON.stringify(plan("phone-capture", [{}, {}])) }));
    expect(await planFilm({ idea: "Two people in a kitchen" })).toMatchObject({ ok: true, plan: { preset: "phone-capture" } });
  });
  test("a planner call that gets no answer is asked once more before it says the model was busy", async () => {
    let calls = 0;
    __setFilmPlanCompleterForTests(async () => { calls++; return calls === 1 ? { ok: false, unavailable: true } : { ok: true, text: JSON.stringify(plan("drama", [{}, {}])) }; });
    expect((await planFilm({ idea: "A porch" })).ok).toBe(true);
    expect(calls).toBe(2);
  });
});
