import { describe, expect, test } from "bun:test";
import { DETECTABLE, directionOf, findThing, parseFindTarget, type AimRequest, type Detection, type FindDeps, type Geometry, type Pose } from "@/lib/findThing";

const geometry: Geometry = { hfov_deg: 75, vfov_deg: 44, yaw_min_deg: -170, yaw_max_deg: 170, pitch_min_deg: -30, pitch_max_deg: 25 };
type Thing = { label: string; bearing: number; elevation?: number; score?: number };

function room(things: Thing[], options: { yaw?: number; pitch?: number; remembered?: number | null; start?: number } = {}) {
  let pose: Pose = { yaw_deg: options.yaw ?? 0, pitch_deg: options.pitch ?? 0, body_yaw_deg: 0, settled: true };
  let time = options.start ?? 0;
  const aims: AimRequest[] = [];
  const visited: number[] = [];
  const lines: string[] = [];
  const sightings: Array<{ bearing_deg: number | null; looked_deg: number[] }> = [];
  let stop = false;
  let noneCount = 0;
  const deps: FindDeps = {
    geometry,
    async aim(request) {
      aims.push(request);
      if (request.yaw_deg !== undefined) pose = { ...pose, yaw_deg: request.yaw_deg };
      if (request.pitch_deg !== undefined) pose = { ...pose, pitch_deg: request.pitch_deg };
      visited.push(pose.yaw_deg);
      time += request.hold_s === 1800 ? 10 : 100;
      return { jpeg: new Uint8Array([1]), pose, light: "bright" };
    },
    async detect() {
      const t = things.find((thing) => Math.abs(((thing.bearing - pose.yaw_deg + 540) % 360) - 180) <= geometry.hfov_deg / 2 && Math.abs((thing.elevation ?? 0) - pose.pitch_deg) <= geometry.vfov_deg / 2);
      if (!t) return [];
      const dx = (pose.yaw_deg - t.bearing) / geometry.hfov_deg;
      const dy = ((t.elevation ?? 0) - pose.pitch_deg) / geometry.vfov_deg;
      return [{ label: t.label, score: t.score ?? 0.9, box: [0.5 + dx - 0.01, 0.5 + dy - 0.01, 0.5 + dx + 0.01, 0.5 + dy + 0.01] as [number, number, number, number] } as Detection];
    },
    say(line) { lines.push(line); },
    shouldStop() { return stop; },
    now() { return time; },
    remembered() { return options.remembered ?? null; },
    sighted(sighting) { sightings.push(sighting); },
  };
  return { deps, aims, visited, lines, sightings, setStop(value: boolean) { stop = value; }, setNoneCount(value: number) { noneCount = value; void noneCount; } };
}

describe("findThing planner", () => {
  test("parses natural targets and rejects directions", () => {
    expect(parseFindTarget("turn to the television")).toBe("tv");
    expect(parseFindTarget("look at the sofa")).toBe("couch");
    expect(parseFindTarget("face the couch")).toBe("couch");
    for (const word of ["me", "us", "you", "here", "this way", "around", "left", "right", "up", "down", "front"]) expect(parseFindTarget(`look at ${word}`)).toBeNull();
  });

  test("tilted head levels before sweeping and finds a TV at 120", async () => {
    const r = room([{ label: "tv", bearing: 120 }], { pitch: -30 });
    const result = await findThing("tv", r.deps);
    expect(result.outcome).toBe("found");
    expect(r.aims[0]).not.toHaveProperty("yaw_deg");
    expect(r.aims[0]).not.toHaveProperty("pitch_deg");
    expect(r.aims.some((a) => a.pitch_deg === 0)).toBe(true);
  });

  test("behind target at 180 is found through edge coverage", async () => {
    const r = room([{ label: "tv", bearing: 180 }]);
    expect((await findThing("tv", r.deps)).outcome).toBe("found");
  });

  test("wrong remembered bearing still finds the target", async () => {
    const r = room([{ label: "tv", bearing: 100 }], { remembered: -120 });
    expect((await findThing("tv", r.deps)).outcome).toBe("found");
    expect(r.visited).toContain(-120);
  });

  test("every reachable stop is visited before all-the-way-around", async () => {
    const r = room([]);
    const result = await findThing("tv", r.deps);
    expect(result.line).toContain("all the way around");
    expect(new Set(r.visited).size).toBeGreaterThanOrEqual(5);
    expect(result.outcome).toBe("not_found");
  });

  test("speaks at once before the first moving aim", async () => {
    const r = room([]);
    await findThing("tv", r.deps);
    const firstMove = r.aims.findIndex((a) => a.yaw_deg !== undefined || a.pitch_deg !== undefined);
    expect(r.lines[0]).toBe("Looking for the TV.");
    expect(firstMove).toBeGreaterThan(0);
  });

  test("centers the target and final aim holds 1800 seconds", async () => {
    const r = room([{ label: "tv", bearing: 70 }]);
    expect((await findThing("tv", r.deps)).outcome).toBe("found");
    const final = r.aims.at(-1)!;
    expect(final.hold_s).toBe(1800);
    expect(Math.abs(r.visited.at(-1)! - 70)).toBeLessThanOrEqual(5);
  });

  test("handles stop", async () => {
    const r = room([]);
    r.setStop(true);
    const result = await findThing("tv", r.deps);
    expect(result).toEqual({ outcome: "stopped", line: "Okay, stopping." });
    expect(r.aims.at(-1)).toMatchObject({ hold_s: 0, max_deg_per_s: 30 });
  });

  test("handles held robot", async () => {
    const deps: FindDeps = { ...room([]).deps, aim: async () => ({ blocked: "held" }) };
    expect(await findThing("tv", deps)).toEqual({ outcome: "blocked", line: "Put me down and I'll look." });
  });

  test("rejects unknown word without moving", async () => {
    const r = room([]);
    expect(await findThing("blarg", r.deps)).toEqual({ outcome: "not_found", line: "I looked all the way around and didn't see a blarg." });
    expect(r.aims.length).toBeGreaterThan(0);
  });

  test("directionOf uses robot-left positive yaw and positive-down pitch", () => {
    const d = directionOf([0.4, 0.4, 0.6, 0.6], { yaw_deg: 20, pitch_deg: 0, body_yaw_deg: 0, settled: true }, geometry);
    expect(directionOf([0.6, 0.6, 0.8, 0.8], { yaw_deg: 20, pitch_deg: 0, body_yaw_deg: 0, settled: true }, geometry).bearing_deg).toBeLessThan(20);
    expect(directionOf([0.4, 0.6, 0.6, 0.8], { yaw_deg: 20, pitch_deg: 0, body_yaw_deg: 0, settled: true }, geometry).elevation_deg).toBeGreaterThan(0);
  });

  test("never claims all the way around when the time ran out", async () => {
    const r = room([]);
    let time = 0;
    const deps: FindDeps = { ...r.deps, now: () => time, aim: async (a) => { time += 9000; return r.deps.aim(a); } };
    const result = await findThing("tv", deps);
    expect(result.line).toBe("I didn't see a TV in front of me. I couldn't check behind me.");
  });

  test("an instant find says nothing before the result", async () => {
    const r = room([{ label: "tv", bearing: 0 }]);
    expect((await findThing("tv", r.deps)).line).toBe("Found it.");
    expect(r.lines).toEqual([]);
  });

  test("parses a request with a name or politeness, and multi-word classes are detectable", () => {
    expect(parseFindTarget("Hey Reachy, can you turn to the TV please?")).toBe("tv");
    expect(parseFindTarget("could you look for the potted plant")).toBe("potted plant");
    expect(parseFindTarget("what is the weather")).toBeNull();
    for (const label of ["potted plant", "dining table", "cell phone", "teddy bear"]) expect(DETECTABLE.has(label)).toBe(true);
    expect(DETECTABLE.has("potted")).toBe(false);
    expect(DETECTABLE.size).toBe(80);
  });

  test("sweeps every reachable stop without zigzagging", async () => {
    const r = room([]);
    await findThing("tv", r.deps);
    let travel = 0;
    let last = 0;
    for (const yaw of r.visited) { travel += Math.abs(yaw - last); last = yaw; }
    expect(travel).toBeLessThanOrEqual(4000);
    expect(r.aims.filter((a) => a.yaw_deg !== undefined).every((a) => a.max_deg_per_s === 60)).toBe(true);
  });

  test("retries a missing picture at the likely pitch", async () => {
    const aims: AimRequest[] = [];
    let calls = 0;
    const base = room([]).deps;
    const result = await findThing("tv", { ...base, aim: async (request) => { aims.push(request); calls++; if (calls === 2) return { none: true }; return { jpeg: new Uint8Array([1]), pose: { yaw_deg: request.yaw_deg ?? 0, pitch_deg: request.pitch_deg ?? 0, body_yaw_deg: 0, settled: true } }; } });
    expect(result.outcome).toBe("not_found");
    expect(aims.some((aim) => aim.yaw_deg !== undefined && aim.pitch_deg === 0)).toBe(true);
  });

  test("unavailable non-detector lookup returns an article-correct line without sweeping", async () => {
    const r = room([]);
    const result = await findThing("lamp", { ...r.deps, detect: async () => ({ detections: [], unavailable: true }) });
    expect(result.line).toBe("I can't look for a lamp right now.");
    expect(r.aims).toHaveLength(1);
  });
});

test("phase2 priors expose the TV label prior", async () => {
  const { priorFor } = await import("@/lib/placeLabels");
  expect(priorFor("tv")).toEqual({ height: "eye", companions: [], avoid: ["couch"], rivals: ["computer monitor", "window", "framed picture", "mirror"] });
});

test("phase2 rows scan likely height first", async () => {
  const r = room([]);
  await findThing("tv", r.deps);
  expect([...new Set(r.aims.map((aim) => aim.pitch_deg).filter((pitch) => pitch !== undefined))]).toEqual([0, -25, 20]);
});

test("phase2 verifier promotes a low score hit on yes", async () => {
  const r = room([{ label: "tv", bearing: 0, score: .4 }]);
  let verified = 0;
  const result = await findThing("tv", { ...r.deps, verify: async () => { verified++; return "yes"; } });
  expect(result.outcome).toBe("found");
  expect(verified).toBe(1);
});

test("phase2 verifier keeps searching after rejecting a weak candidate", async () => {
  const r = room([{ label: "tv", bearing: 0, score: .4 }]);
  let verified = 0;
  const result = await findThing("tv", { ...r.deps, verify: async () => { verified++; return "no"; } });
  expect(result.outcome).toBe("not_found");
  expect(verified).toBeGreaterThan(1);
});

test("phase3 elevation starts a remembered thing at its saved pitch", async () => {
  const r = room([{ label: "tv", bearing: 40, elevation: 18 }], { remembered: 40, pitch: 0 });
  const result = await findThing("tv", { ...r.deps, remembered: () => 40, rememberedPitch: () => 18 } as FindDeps);
  expect(result.outcome).toBe("found");
  expect(r.aims.some((aim) => aim.yaw_deg === 40 && aim.pitch_deg === 18)).toBe(true);
});

const sweepAims = async (target: string, extra: Partial<FindDeps> = {}) => {
  const r = room([]);
  await findThing(target, { ...r.deps, ...extra });
  return r.aims.filter((aim) => aim.yaw_deg !== undefined);
};

test("phase2 rows: a dog is searched down first and a ceiling fan up first", async () => {
  expect((await sweepAims("dog"))[0]!.pitch_deg).toBe(20);
  expect((await sweepAims("ceiling fan"))[0]!.pitch_deg).toBe(-25);
});

test("phase2 priors: heard, companion and avoided directions reorder stops and remove none", async () => {
  const row = async (hints?: { heard?: number; near: number[]; away: number[] }) =>
    (await sweepAims("tv", hints ? { hints: () => hints } : {})).filter((aim) => aim.pitch_deg === 0).map((aim) => Math.round(aim.yaw_deg!));
  const plain = await row();
  const heard = await row({ heard: 170, near: [], away: [] });
  const near = await row({ near: [-100], away: [] });
  const away = await row({ near: [], away: [plain[0]!] });
  expect(Math.abs(heard[0]! - 170)).toBeLessThan(40);
  expect(Math.abs(near[0]! + 100)).toBeLessThan(40);
  expect(away[0]).not.toBe(plain[0]);
  for (const reordered of [heard, near, away]) expect([...reordered].sort((a, b) => a - b)).toEqual([...plain].sort((a, b) => a - b));
});
