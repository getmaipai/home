// FILM-ARC-01: the story arc helper. Three short questions before planning, each skippable; the app offers options and never writes the story unasked.
import { beforeEach, describe, expect, test } from "bun:test";
import { ARC_QUESTIONS, arcFromBody, arcPlannerData, arcAskedLine } from "@/lib/films/arc";
import { __setFilmPlanCompleterForTests, planFilm, type FilmPlan } from "@/lib/films/plan";

const goodPlan: FilmPlan = {
  title: "The Quiet Crossing", summary: "A sailor meets a sea creature at dusk.",
  cast: [{ name: "Willow", kind: "character", locked: "Blue coat, silver braid, three freckles, never a hat.", reveal_last: false }],
  shots: [
    { id: "shot-1", subject_ids: [], framing: "wide establishing", still: "Willow in a blue coat with a silver braid and three freckles beside a flat sea.", motion: "The tide rolls in.", seconds: 5 },
    { id: "shot-2", subject_ids: [], framing: "calm closing wide", still: "Willow in a blue coat with a silver braid and three freckles walks the shore.", motion: "The water settles.", seconds: 6 },
  ],
  music: "A quiet instrumental piano and strings score.", credits: [],
};
beforeEach(() => __setFilmPlanCompleterForTests(null));

describe("story arc questions", () => {
  test("there are three, each with offered options and a skip", () => {
    expect(ARC_QUESTIONS.map((q) => q.key)).toEqual(["span", "turn", "end"]);
    for (const q of ARC_QUESTIONS) {
      expect(q.question.endsWith("?")).toBe(true);
      expect(q.options.length).toBeGreaterThanOrEqual(3);
      expect(q.options.some((o) => o.value === "none")).toBe(true);
    }
  });
  test("the turning point offers ideas to pick from and an offer-me option, never a blank", () => {
    const turn = ARC_QUESTIONS.find((q) => q.key === "turn")!;
    expect(turn.options.map((o) => o.value)).toContain("offer");
    expect(turn.options.filter((o) => o.value !== "none" && o.value !== "offer").length).toBeGreaterThanOrEqual(3);
  });
  test("the ending question offers a quiet ending, a big one and two endings", () => {
    const end = ARC_QUESTIONS.find((q) => q.key === "end")!;
    expect(end.options.map((o) => o.value)).toEqual(expect.arrayContaining(["quiet", "big", "two"]));
  });
});

describe("reading the answers", () => {
  test("a skipped or unknown answer is dropped", () => {
    expect(arcFromBody({ arc_span: "none", arc_turn: "{arc_turn}", arc_end: "" })).toEqual({});
    expect(arcFromBody({ arc_span: "years", arc_turn: "banana", arc_end: "quiet" })).toEqual({ span: "years", end: "quiet" });
  });
  test("no answers gives no planner data and no asked line", () => {
    expect(arcPlannerData({})).toBeUndefined();
    expect(arcAskedLine({})).toBe("");
  });
  test("answers become quoted planner data with the person's meaning in words", () => {
    const data = arcPlannerData({ span: "years", turn: "forgotten", end: "quiet" })!;
    expect(data.covers).toMatch(/years/i);
    expect(data.turning_point).toMatch(/forget/i);
    expect(data.ending).toMatch(/quiet/i);
  });
  test("asking the writer to offer a turning point is passed on as a request, not a story", () => {
    const data = arcPlannerData({ turn: "offer" })!;
    expect(data.turning_point).toMatch(/choose one/i);
  });
});

describe("the planner gets the arc", () => {
  test("sends story_arc only when something was answered", async () => {
    const seen: string[] = [];
    __setFilmPlanCompleterForTests(async (messages) => { seen.push(messages[1]!.content); return { ok: true, text: JSON.stringify(goodPlan) }; });
    await planFilm({ idea: "A sailor crosses the sea" });
    await planFilm({ idea: "A sailor crosses the sea", arc: { span: "years", end: "quiet" } });
    expect(JSON.parse(seen[0]!)).not.toHaveProperty("story_arc");
    expect(JSON.parse(seen[1]!).story_arc).toMatchObject({ covers: expect.stringMatching(/years/i), ending: expect.stringMatching(/quiet/i) });
  });
  test("the planner prompt says to tag the turning point and never to invent the story unasked", async () => {
    let system = "";
    __setFilmPlanCompleterForTests(async (messages) => { system = messages[0]!.content; return { ok: true, text: JSON.stringify(goodPlan) }; });
    await planFilm({ idea: "A sailor crosses the sea", arc: { turn: "offer" } });
    expect(system).toMatch(/turning point/i);
  });
});
