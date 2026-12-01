import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createMediaProduction } from "@/lib/mediaProductions";
import { createMediaSubject } from "@/lib/mediaSubjects";
import { bedPlan, MAX_BEDS } from "@/lib/films/soundBeds";
import { runFilm, type FilmEngines } from "@/lib/films/run";
import type { FilmPlan } from "@/lib/films/plan";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

const shot = (id: string, over: Record<string, unknown> = {}) => ({ id, subject_ids: [], framing: "medium", still: "Willow in a blue coat and silver braid.", motion: "Moves slowly.", seconds: 5, ...over });
const base = (shots: Array<Record<string, unknown>>, preset = "drama"): FilmPlan => ({ title: "Crossing", summary: "A crossing.", preset, cast: [{ name: "Willow", kind: "character", locked: "Blue coat and silver braid." }], shots: shots.map((o, i) => shot(`s${i + 1}`, o)), music: "Soft piano.", credits: [] } as unknown as FilmPlan);

describe("sound bed plan", () => {
  test("one bed per run of one location, timed from the cut list with a quarter second of overlap at each change of place, from the run's first sound sentence", () => {
    const beds = bedPlan(base([{ location: "Kitchen", sound: "A fridge hums." }, { location: "Kitchen", sound: "A tap drips." }, { location: "Porch", sound: "Crickets chirp." }, { location: "Kitchen", sound: "A fridge hums." }], "doorbell-camera"));
    expect(beds.map((b) => [b.location, b.description, b.start_s, b.seconds])).toEqual([["Kitchen", "A fridge hums.", 0, 10.25], ["Porch", "Crickets chirp.", 9.75, 5.5], ["Kitchen", "A fridge hums.", 14.75, 5.25]]);
  });
  test("no sound sentence means no bed; the bed count is capped; the engine length is capped", () => {
    expect(bedPlan(base([{}, {}]))).toEqual([]);
    const many = bedPlan(base(Array.from({ length: 12 }, (_, i) => ({ location: `Place ${i % 2 ? "A" : "B"}${i}`, sound: "Wind." }))));
    expect(many.length).toBe(MAX_BEDS);
    const long = bedPlan(base([{ location: "Hall", sound: "Echo.", seconds: 10 }, { location: "Hall", seconds: 10 }, { location: "Hall", seconds: 10 }, { location: "Hall", seconds: 10 }, { location: "Hall", seconds: 10 }]));
    expect(long[0]!.seconds).toBe(50);
    expect(long[0]!.make_seconds).toBe(40);
  });
});

let actor: PersonRow;
function person(id: string): PersonRow { const now = new Date().toISOString(); db.insert(people).values({ id, displayName: id, role: "adult", avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run(); return db.select().from(people).all().find((r) => r.id === id)!; }
function fake(calls: string[]): FilmEngines & { assembled: unknown[] } {
  const assembled: unknown[] = [];
  return { assembled,
    async waitForIdle() {},
    async ensureSubject(input) { return createMediaSubject(actor, { name: input.name, kind: input.kind, look: input.locked }).id; },
    async makeStill({ shot }) { return `picture:${shot.id}`; },
    async makeClip({ shot }) { return `clip:${shot.id}`; },
    async makeMusic() { calls.push("music"); return "music-1"; },
    async makeBed({ description }) { calls.push(`bed:${description}`); return `bed:${description}`; },
    async assemble(input) { assembled.push(input); return "cut-1"; },
  };
}
describe("film run: sound beds", () => {
  beforeEach(() => resetDb());
  test("a bed is made per location run and handed to assemble with its time; a failed bed never fails the film", async () => {
    actor = person("bed-owner");
    const plan = base([{ location: "Kitchen", sound: "A fridge hums." }, { location: "Porch", sound: "Crickets chirp." }, { location: "Porch" }], "doorbell-camera");
    const calls: string[] = [], engines = fake(calls);
    const failing = engines.makeBed!;
    engines.makeBed = async (input, options) => { if (input.description.includes("Crickets")) throw new Error("sound engine down"); return failing(input, options); };
    const result = await runFilm({ actor, productionId: createMediaProduction(actor, { title: "Draft" }).id, plan, engines, signal: new AbortController().signal });
    expect(result.finished_cut_file_ids).toEqual(["cut-1"]);
    const sent = engines.assembled[0] as { beds?: Array<{ fileId: string; start_s: number; seconds: number }> };
    expect(sent.beds).toEqual([{ fileId: "bed:A fridge hums.", start_s: 0, seconds: 5.25 }]);
  });
  test("a type with no score still gets its bed, and an engine with no makeBed makes none", async () => {
    actor = person("bed-owner2");
    const plan = base([{ location: "Porch", sound: "Crickets." }, { location: "Porch" }], "doorbell-camera");
    const calls: string[] = [], engines = fake(calls);
    await runFilm({ actor, productionId: createMediaProduction(actor, { title: "Draft" }).id, plan, engines, signal: new AbortController().signal });
    expect(calls).toEqual(["bed:Crickets."]);
    const bare = fake([]); delete (bare as { makeBed?: unknown }).makeBed;
    await runFilm({ actor, productionId: createMediaProduction(actor, { title: "Draft2" }).id, plan, engines: bare, signal: new AbortController().signal });
    expect((bare.assembled[0] as { beds?: unknown[] }).beds ?? []).toEqual([]);
  });
});
