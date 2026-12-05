import { beforeEach, describe, expect, test } from "bun:test";
import { __setFilmPlanCompleterForTests, __setFilmPlanRetryDelayForTests, FILM_MOTION_RULES, FILM_PLAN_PROMPT, planFilm, planLint, type FilmPlan } from "@/lib/films/plan";

const shot = (id: string, over: Record<string, unknown> = {}) => ({ id, subject_ids: [], framing: "medium close-up", still: "Willow in a blue coat stands on the porch steps in soft light.", motion: "she turns the key over", seconds: 5, ...over });
const plan = (preset: string, shots: Array<Record<string, unknown>>): FilmPlan => ({
  title: "Door", summary: "A door.", preset, cast: [{ name: "Willow", kind: "character", locked: "Blue coat, silver braid, three freckles." }, { name: "Porch", kind: "place", locked: "A wooden porch with a green door." }],
  shots: shots.map((over, i) => shot(`s${i}`, over)), music: "Quiet piano.", credits: [],
} as unknown as FilmPlan);
const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

beforeEach(() => { __setFilmPlanCompleterForTests(null); __setFilmPlanRetryDelayForTests(1); });

describe("plan lint", () => {
  test("allows a line to continue across shots (0.4 s a word)", () => {
    const lint = planLint(plan("drama", [{}, { seconds: 3, line: words(10) }]));
    expect(lint.blocking).toEqual([]);
    expect(planLint(plan("drama", [{}, { seconds: 5, line: words(10) }])).blocking).toEqual([]);
  });
  test("blocks a transition the type does not allow, never the first shot's, and lets a cinema type fade", () => {
    expect(planLint(plan("talking-head", [{}, { transition: "dissolve" }])).blocking.join(" ")).toMatch(/shot 2.*dissolve.*talking-head/i);
    expect(planLint(plan("drama", [{}, { transition: "wipeleft" }])).blocking.join(" ")).toMatch(/wipeleft/);
    expect(planLint(plan("drama", [{ transition: "wipeleft" }, { transition: "fade" }, {}])).blocking).toEqual([]);
  });
  test("the rest are notes, not blocks", () => {
    const lint = planLint(plan("drama", [{ framing: "medium", location: "Porch" }, { line: words(16), seconds: 6 }, { framing: "wide shot", line: words(3) }]));
    expect(lint.blocking).toEqual([]);
    expect(lint.notes.join(" ")).toMatch(/location Porch.*wide/i);
    expect(lint.notes.join(" ")).toMatch(/shot 2.*continues beyond/i);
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
    expect(calls).toBe(1);
  });
});

describe("planner motion, air and performance rules", () => {
  test("a second rules block with its own cap carries the motion, air and performance rules", () => {
    expect(FILM_PLAN_PROMPT).toContain(FILM_MOTION_RULES);
    expect(FILM_MOTION_RULES.length).toBeLessThan(1500);
    for (const phrase of ["only what changes", "one air element", "one background element", "settled frame"]) expect(FILM_MOTION_RULES).toContain(phrase);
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

import { clearUnaskedReveals } from "@/lib/films/plan";
describe("a plan that is empty of a film is refused before any picture (the talking-head with no speech)", () => {
  const talk = (shots: Array<Record<string, unknown>>) => plan("talking-head", shots.map((s) => ({ still: "Willow looks into the lens, medium close-up, soft side key.", ...s })));
  test("a talking head with no on-camera line is blocked; with lines in most shots it passes", () => {
    expect(planLint(talk([{}, {}, {}])).blocking.join(" ")).toMatch(/talking-head.*on-camera lines/i);
    expect(planLint(talk([{ line: "This grinder is loud." }, { line: "But the coffee is great." }, {}])).blocking).toEqual([]);
  });
  test("a brief that quotes or says speech needs a line; says nothing does not", () => {
    const quiet = plan("drama", [{}, {}]);
    expect(planLint(quiet, 'Two people talk and she says "come in"').blocking.join(" ")).toMatch(/spoken/i);
    expect(planLint(quiet, "One hands the other an old key and says nothing for a while").blocking).toEqual([]);
    expect(planLint(plan("doorbell-camera", [{ line: "Hi there.", framing: "wide fisheye view", motion: "static frame" }, { framing: "wide fisheye view", motion: "static frame" }]), 'A courier calls out "package!"').blocking).toEqual([]);
  });
  test("a shot whose picture names nobody in the cast is blocked", () => {
    expect(planLint(plan("drama", [{}, { still: "A plain empty room with a window and soft morning light." }])).blocking.join(" ")).toMatch(/shot 2.*names no one/i);
  });
  test("a creature the brief and the cast never mention is blocked", () => {
    const lint = planLint(plan("drama", [{ framing: "medium with the character facing the camera and the creature behind the shoulder" }, {}]), "A creator reviews a coffee grinder");
    expect(lint.blocking.join(" ")).toMatch(/shot 1.*creature/i);
    expect(planLint(plan("drama", [{ framing: "the creature behind the shoulder" }, {}]), "A sailor meets a sea creature").blocking).toEqual([]);
  });
  test("the prompt no longer hands the planner a creature to copy", () => {
    expect(FILM_PLAN_PROMPT).not.toContain("creature behind");
    expect(FILM_PLAN_PROMPT).toMatch(/talking-head.*long lines may span/s);
  });
});
describe("a hidden reveal is kept only when the brief asks for one", () => {
  const withReveal = (): FilmPlan => ({ ...plan("talking-head", [{ still: "Willow holds the coffee grinder and talks.", line: "This grinder is loud." }, { still: "Willow smiles at the camera." }]), cast: [{ name: "Willow", kind: "character", locked: "Blue coat." }, { name: "Coffee Grinder", kind: "prop", locked: "A black metal grinder.", reveal_last: true }] } as unknown as FilmPlan);
  test("a review of a product is not a reveal: the flag is cleared and the shots keep their words", () => {
    const cleared = clearUnaskedReveals(withReveal(), "A creator reviews a coffee grinder to the camera");
    expect(cleared.cast.every((m) => m.reveal_last !== true)).toBe(true);
    expect(cleared.shots[0]!.line).toBe("This grinder is loud.");
  });
  test("a brief that asks for a reveal keeps it", () => {
    expect(clearUnaskedReveals(withReveal(), "A mug ad. Reveal the writing only at the end.").cast.some((m) => m.reveal_last === true)).toBe(true);
  });
});

describe("a named talking head is told, next to the data, what its shots must carry", () => {
  test("the planner request carries the type's required fields, and a blocking lint gets a third try", async () => {
    const sent: string[] = [];
    let calls = 0;
    __setFilmPlanCompleterForTests(async (messages) => { calls++; sent.push(messages[1]!.content); return { ok: true, text: JSON.stringify(calls < 3 ? plan("talking-head", [{}, {}, {}]) : plan("talking-head", [{ line: "It grinds fast." }, { line: "It is loud." }, { line: "Buy it." }])) }; });
    const result = await planFilm({ idea: "A creator looks into the camera and reviews a coffee grinder in three short sentences" });
    expect(sent[0]).toContain("required_for_this_type");
    expect(sent[0]).toMatch(/every shot has a line/i);
    expect(calls).toBe(3);
    expect(result.ok).toBe(true);
  });
});

import { FILM_PLAN_RESPONSE_FORMAT, fillSceneFields } from "@/lib/films/plan";
describe("every shot carries a sound sentence and a location (items 4 and 5 are fed)", () => {
  const withPlaces = (shots: Array<Record<string, unknown>>, places: string[]): FilmPlan => ({
    ...plan("drama", shots), cast: [{ name: "Willow", kind: "character", locked: "Blue coat, silver braid." }, ...places.map((name) => ({ name, kind: "place", locked: `The ${name}, lit by a window.` }))],
  } as unknown as FilmPlan);
  test("the model's response format requires sound and location on each shot", () => {
    const shots = (FILM_PLAN_RESPONSE_FORMAT.json_schema.schema as { properties: { shots: { items: { required: string[] } } } }).properties.shots.items;
    expect(shots.required).toEqual(expect.arrayContaining(["sound", "location"]));
  });
  test("a shot with neither gets the one place's name and a positive sound sentence", () => {
    const filled = fillSceneFields(withPlaces([{}, {}], ["Kitchen"]));
    expect(filled.shots.map((s) => s.location)).toEqual(["Kitchen", "Kitchen"]);
    expect(filled.shots[0]!.sound).toMatch(/kitchen/i);
    expect(filled.shots[0]!.sound).not.toMatch(/\b(no|not|without)\b/i);
  });
  test("with several places the one the picture names wins, else the shot before, else the first", () => {
    const filled = fillSceneFields(withPlaces([{ still: "Willow stands on the Porch in a blue coat." }, {}, { still: "Willow in the Kitchen." }], ["Kitchen", "Porch"]));
    expect(filled.shots.map((s) => s.location)).toEqual(["Porch", "Porch", "Kitchen"]);
  });
  test("a film with no place entry still groups its shots under one location; written fields stay", () => {
    const filled = fillSceneFields(withPlaces([{ location: "Hall", sound: "Echoing footsteps." }, {}], []));
    expect(filled.shots[0]).toMatchObject({ location: "Hall", sound: "Echoing footsteps." });
    expect(filled.shots[1]!.location).toBeTruthy();
    expect(filled.shots[1]!.sound).toBeTruthy();
  });
  test("a plan from the model with neither field comes out filled", async () => {
    __setFilmPlanCompleterForTests(async () => ({ ok: true, text: JSON.stringify(withPlaces([{}, {}], ["Kitchen"])) }));
    const result = await planFilm({ idea: "A key is handed over in a kitchen" });
    expect(result.ok && result.plan.shots.every((s) => s.location === "Kitchen" && !!s.sound)).toBe(true);
  });
});

import { applyAssemblyPolicy, assemblyFor } from "@/lib/films/assemblyPolicy";
import { listFilmTypeProfiles } from "@/lib/films/reelFormats";
describe("a fixed-camera type (doorbell) is one stationary frame", () => {
  const door = (shots: Array<Record<string, unknown>>) => plan("doorbell-camera", shots.map((s) => ({ framing: "wide fisheye side-mounted view", motion: "static frame", ...s })));
  test("a doorbell still never names or shows the door or the doorbell (the camera hangs at the side of the door)", () => {
    const blocked = planLint(door([{ still: "Willow stands at the front door facing the lens" }, {}])).blocking;
    expect(blocked.some((line) => /never shows the door or the doorbell/.test(line))).toBe(true);
    expect(planLint(door([{ still: "Willow walks up the porch steps toward the camera past the railing, the walkway and the driveway behind her" }, {}])).blocking).toEqual([]);
  });
  test("only the doorbell profile is fixed, and the profile says so as data", () => {
    expect(listFilmTypeProfiles().filter((p) => p.camera === "fixed").map((p) => p.id)).toEqual(["doorbell-camera"]);
    expect(assemblyFor({ preset: "doorbell-camera" }).camera).toBe("fixed");
  });
  test("lint blocks a camera move, a close-up and a change of frame", () => {
    expect(planLint(door([{}, {}])).blocking).toEqual([]);
    expect(planLint(door([{ motion: "slow push in" }, {}])).blocking.join(" ")).toMatch(/shot 1.*camera does not move/i);
    expect(planLint(door([{}, { framing: "extreme close-up of her face" }])).blocking.join(" ")).toMatch(/shot 2.*close/i);
    expect(planLint(door([{}, { framing: "medium shot from the side" }])).blocking.join(" ")).toMatch(/shot 2.*same frame/i);
  });
  test("other types may move the camera", () => {
    expect(planLint(plan("drama", [{ motion: "slow push in" }, { framing: "close-up" }])).blocking).toEqual([]);
  });
  test("the policy locks the frame in code whatever the model wrote, with straight cuts", () => {
    const locked = applyAssemblyPolicy(door([{ motion: "slow push in" }, { framing: "close-up", motion: "pan left", transition: "dissolve" }]));
    expect(locked.shots.map((s) => s.framing)).toEqual(["wide fisheye side-mounted view", "wide fisheye side-mounted view"]);
    expect(locked.shots.every((s) => /static frame/i.test(s.motion))).toBe(true);
    expect(locked.shots[1]!.transition).toBeUndefined();
  });
  test("the planner is told the setup in one sentence, with the action in order inside the frame", async () => {
    const sent: string[] = [];
    __setFilmPlanCompleterForTests(async (m) => { sent.push(m[1]!.content); return { ok: true, text: JSON.stringify(door([{}, {}])) }; });
    await planFilm({ idea: "A delivery person leaves a parcel at the front door and waves at the doorbell camera" });
    expect(sent[0]).toMatch(/one stationary, very wide fisheye frame/i);
    expect(sent[0]).toMatch(/static frame/i);
  });
});
