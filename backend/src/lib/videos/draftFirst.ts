// DRAFT-FIRST-01: Generate makes the cheapest level first; "Make this one better" improves that exact take. Two ways, said plainly to the person:
//   same_seed: render again at the next level with the take's saved seed, only when the Stack has proven that matches the take (it has not: see
//              data-scratch/research/draft-first-stack-answer-2026-11-30.md), so the flag is off;
//   clearer:   the existing clearer step (the Stack's upscale) on that exact file. Not a new take.
// The seed stays on the take's record and is never shown. No model names and no money here.
import type { PersonRow } from "@/types";
import { bodyOfVideoJob, makeAudienceOf, makeVideoFor } from "./make";
import { startSharpen } from "./clipEditStart";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { videoJobs } from "@/db/schema";
import { getVideoJobFor, type VideoJob } from "./jobs";

/** Flip to true once the Stack measures a matching take pair (same words and seed, a lower and a higher level) and says yes. */
export const STACK_SAME_SEED_RERENDER = false;

export type Level = "standard" | "boost" | "max";
export const nextLevel = (level: Level): Level | null => level === "standard" ? "boost" : level === "boost" ? "max" : null;

export type StartResult = { ok: true; id: string; state: string } | { ok: false; status: number; error: string; code: string; locked?: true };
export type BetterResult = (StartResult & { ok: true; way: "same_seed" | "clearer"; line: string }) | Extract<StartResult, { ok: false }>;

export interface BetterDeps {
  sameSeed: boolean;
  rerender: (source: VideoJob, tier: Level, seed: number) => Promise<StartResult>;
  clearer: (source: VideoJob) => Promise<StartResult>;
}

export const SAME_SEED_LINE = "Made it again at a higher level with the same take.";
export const CLEARER_LINE = "Made a clearer copy of this exact clip. It is not a new take.";

export const betterLabel = (minutes: number | null): string => `Make this one better, ${minutes === null ? "no estimate yet" : `about ${minutes} min`}`;

/** The seed the take was made with, kept on its file (the owner's record); never shown. */
const savedSeed = (source: VideoJob): number | null => source.files.find((file) => !file.poster_id)?.seed ?? source.request.seed ?? null;

export async function makeThisOneBetter(_actor: PersonRow, source: VideoJob, deps: BetterDeps): Promise<BetterResult> {
  const level = (source.request.tier ?? (source.request.quality === "detailed" ? "boost" : "standard")) as Level;
  const next = nextLevel(level);
  const seed = savedSeed(source);
  if (deps.sameSeed && next && seed) {
    const made = await deps.rerender(source, next, seed);
    return made.ok ? { ...made, way: "same_seed", line: SAME_SEED_LINE } : made;
  }
  const made = await deps.clearer(source);
  return made.ok ? { ...made, way: "clearer", line: CLEARER_LINE } : made;
}

export function defaultBetterDeps(actor: PersonRow): BetterDeps {
  return {
    sameSeed: STACK_SAME_SEED_RERENDER,
    rerender: async (source, tier, seed) => {
      const made = await makeVideoFor(actor, { ...bodyOfVideoJob(source), tier, seed }, { audience: makeAudienceOf(actor) });
      return made.ok ? { ok: true, id: made.job.id, state: made.job.state } : { ok: false, status: made.status, error: made.error, code: made.code };
    },
    clearer: async (source) => {
      const started = await startSharpen(actor, source.id);
      return started.ok ? { ok: true, id: started.job.id, state: started.job.state } : { ok: false, status: started.status, error: started.error, code: started.code, ...(started.locked ? { locked: true as const } : {}) };
    },
  };
}

/** The newest finished take of one shot of a film (the film's own clip job), the one Make this shot better acts on. */
export function latestShotTake(person: PersonRow, productionId: string, shotId: string): VideoJob | null {
  const rows = db.select().from(videoJobs).where(and(eq(videoJobs.personId, person.id), eq(videoJobs.state, "done"))).orderBy(desc(videoJobs.updatedAt)).limit(300).all();
  for (const row of rows) {
    let request: { production_id?: string; shot_id?: string };
    try { request = JSON.parse(row.request) as typeof request; } catch { continue; }
    if (request.production_id === productionId && request.shot_id === shotId) return getVideoJobFor(person, row.id);
  }
  return null;
}
