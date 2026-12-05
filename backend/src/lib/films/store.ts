import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { filmRuns } from "@/db/schema";
import { randomSuffix } from "@/lib/id";
import type { PersonRow } from "@/types";
import { facelessFilmPlanSchema, filmPlanSchema, type FilmPlan } from "./plan";
import { reduceProduction } from "./productionReducer";

export type FilmRunState = "planning" | "waiting_for_go" | "running" | "done" | "failed" | "cancelled";
export type FilmRunStage = "Plan" | "Cast" | "Stills" | "Clips" | "Music" | "Assemble" | null;
export const FILM_RESTART_LINE = "The hub restarted while this film was being made. Press Resume to continue.";
export interface FilmRun { id: string; person_id: string; production_id: string | null; idea: string; plan: FilmPlan | null; faceless: boolean; stills_first: boolean; boot_resumes: number; music_file_id: string | null; state: FilmRunState; stage: FilmRunStage; done_steps: number; total_steps: number; film_file_id: string | null; note: string | null; error_line: string | null; go_ahead: boolean; /** LONGFORM-01: the parent run of a long-form production, and the scene this run belongs to. */ parent_id: string | null; scene_key: string | null; created_at: string; updated_at: string }
function decode(row: typeof filmRuns.$inferSelect): FilmRun {
  let plan: FilmPlan | null = null; let faceless = false; let stillsFirst = false; let bootResumes = 0; let musicFileId: string | null = null; let state = row.state as FilmRunState; let errorLine = row.errorLine;
  if (row.planJson) {
    try { const saved = JSON.parse(row.planJson) as { faceless?: unknown; plan?: unknown; stills_first?: unknown; boot_resumes?: unknown; music_file_id?: unknown }; const wrapped = saved && typeof saved === "object" && "plan" in saved; const raw = wrapped ? saved.plan : saved; faceless = saved?.faceless === true; stillsFirst = saved?.stills_first === true; bootResumes = Number.isSafeInteger(saved?.boot_resumes) && (saved.boot_resumes as number) >= 0 ? saved.boot_resumes as number : 0; musicFileId = typeof saved?.music_file_id === "string" ? saved.music_file_id : null; if (raw !== null) { const parsed = (faceless ? facelessFilmPlanSchema : filmPlanSchema).safeParse(raw); if (parsed.success) plan = parsed.data; else { state = "failed"; errorLine = "The saved film plan could not be read. Start a new film."; } } }
    catch { state = "failed"; errorLine = "The saved film plan could not be read. Start a new film."; }
  }
  return { id: row.id, person_id: row.personId, production_id: row.productionId, idea: row.idea, plan, faceless, stills_first: stillsFirst, boot_resumes: bootResumes, music_file_id: musicFileId, state, stage: row.stage as FilmRunStage, done_steps: row.doneSteps, total_steps: row.totalSteps, film_file_id: row.filmFileId, note: row.note, error_line: errorLine, go_ahead: row.goAhead, parent_id: row.parentId, scene_key: row.sceneKey, created_at: row.createdAt, updated_at: row.updatedAt };
}
export function createFilmRun(actor: PersonRow, input: { idea: string; goAhead: boolean; faceless?: boolean; stillsFirst?: boolean; musicFileId?: string; parentId?: string; sceneKey?: string }): FilmRun {
  const now = new Date().toISOString(), id = `film-${randomSuffix(12)}`;
  db.insert(filmRuns).values({ id, personId: actor.id, productionId: null, idea: input.idea, planJson: JSON.stringify({ plan: null, faceless: input.faceless === true, stills_first: input.stillsFirst === true, boot_resumes: 0, music_file_id: input.musicFileId ?? null }), state: "planning", stage: "Plan", doneSteps: 0, totalSteps: 0, filmFileId: null, note: null, errorLine: null, goAhead: input.goAhead, parentId: input.parentId ?? null, sceneKey: input.sceneKey ?? null, createdAt: now, updatedAt: now }).run();
  return getFilmRun(actor, id)!;
}
export function getFilmRun(actor: PersonRow, id: string): FilmRun | null { const row = db.select().from(filmRuns).where(and(eq(filmRuns.id, id), eq(filmRuns.personId, actor.id))).get(); return row ? decode(row) : null; }
export function updateFilmRun(actor: PersonRow, id: string, patch: Partial<Omit<FilmRun,"id"|"person_id"|"created_at"|"updated_at"|"plan">> & { plan?: FilmPlan | null }): FilmRun | null {
  const current = db.select().from(filmRuns).where(and(eq(filmRuns.id,id),eq(filmRuns.personId,actor.id))).get(); if (!current) return null;
  const decodedCurrent = decode(current);
  const next = reduceProduction(decodedCurrent, patch);
  const values: Record<string, unknown> = { updatedAt: new Date().toISOString() };
  const map = { production_id:"productionId", state:"state", stage:"stage", done_steps:"doneSteps", total_steps:"totalSteps", film_file_id:"filmFileId", note:"note", error_line:"errorLine", go_ahead:"goAhead", parent_id:"parentId", scene_key:"sceneKey" } as const;
  for (const [key,column] of Object.entries(map)) if ((patch as Record<string,unknown>)[key] !== undefined) values[column] = (next as unknown as Record<string,unknown>)[key];
  if (patch.plan !== undefined || patch.faceless !== undefined || patch.stills_first !== undefined || patch.boot_resumes !== undefined || patch.music_file_id !== undefined) {
    const faceless = next.faceless;
    const plan = next.plan;
    values.planJson = JSON.stringify({ plan: plan === null ? null : (faceless ? facelessFilmPlanSchema : filmPlanSchema).parse(plan), faceless, stills_first: next.stills_first, boot_resumes: next.boot_resumes, music_file_id: next.music_file_id });
  }
  db.update(filmRuns).set(values as never).where(eq(filmRuns.id,id)).run(); return getFilmRun(actor,id);
}
export function listFilmRunsInStates(states: FilmRunState[]): FilmRun[] { return db.select().from(filmRuns).where(inArray(filmRuns.state,states)).all().map(decode); }
export function failInterruptedFilmRuns(): void {
  const rows = db.select().from(filmRuns).where(inArray(filmRuns.state,["planning","running"])).all();
  for (const row of rows) {
    const next = reduceProduction(decode(row), { state: "failed", error_line: FILM_RESTART_LINE });
    db.update(filmRuns).set({ state: next.state, errorLine: next.error_line, updatedAt: new Date().toISOString() }).where(eq(filmRuns.id, row.id)).run();
  }
}
/** LONGFORM-03: the film runs of one long-form production, oldest first. */
export function listFilmRunsByParent(actor: PersonRow, parentId: string): FilmRun[] { return db.select().from(filmRuns).where(and(eq(filmRuns.parentId, parentId), eq(filmRuns.personId, actor.id))).all().map(decode); }
/** LONGFORM-04: the newest unfinished part for this parent production and exact planned idea. */
export function findResumableFilmRun(actor: PersonRow, parentId: string, idea: string): FilmRun | null {
  return listFilmRunsByParent(actor, parentId).filter((run) => run.idea === idea && run.state !== "done").sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
}
