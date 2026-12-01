import { beforeEach, describe, expect, test } from "bun:test";
import { __setFilmPlanCompleterForTests, FILM_MOTION_RULES, FILM_PLAN_PROMPT, planFilm, planLint, type FilmPlan } from "@/lib/films/plan";

const shot = (id: string, over: Record<string, unknown> = {}) => ({ id, subject_ids: [], framing: "medium close-up", still: "Willow in a blue coat stands by the door in soft light.", motion: "she turns the key over", seconds: 5, ...over });
const plan = (preset: string, shots: Array<Record<string, unknown>>): FilmPlan => ({
  title: "Door", summary: "A door.", preset, cast: [{ name: "Willow", kind: "character", locked: "Blue coat, silver braid, three freckles." }, { name: "Porch", kind: "place", locked: "A wooden porch with a green door." }],
  shots: shots.map((over, i) => shot(`s${i}`, over)), music: "Quiet piano.", credits: [],
} as unknown as FilmPlan);
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

beforeEach(() => __setFilmPlanCompleterForTests(null));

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
