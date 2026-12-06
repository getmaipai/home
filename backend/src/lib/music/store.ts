// MUSIC-GEN-03: the one job store and deletion boundary. No attachment imports: forget can stop watchers before deleting files.
import { isGeneratedFile } from "@/lib/libraryProvenance";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { attachments, musicJobs } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { audienceBand } from "@/lib/audience";
import { cancelOrDeleteMusic } from "./stack";
import type { MusicJob, GenerationProvenance } from "./types";
export const TEMP_MS = 2 * 60 * 60 * 1000;
export const memory = new Map<string, MusicJob>();
export const liveJobs = new Map<string, MusicJob>();
export const watching = new Map<string, AbortController>();
const removed = new Set<string>();
export const temporarySongs = new Map<string, { bytes: Uint8Array; jobId: string; personId: string; conversationId: string; createdAt: number; provenance: GenerationProvenance }>();
function fromRow(row: typeof musicJobs.$inferSelect): MusicJob {
  return { ...row, request: JSON.parse(row.request) as MusicJob["request"], task: row.task as MusicJob["task"], state: row.state as MusicJob["state"], temporary: false };
}
/** The state last stored for this job, or null when none is stored yet. */
export function storedMusicState(job: MusicJob): string | null {
  if (job.temporary) return memory.get(job.id)?.state ?? null;
  return db.select({ state: musicJobs.state }).from(musicJobs).where(eq(musicJobs.id, job.id)).get()?.state ?? null;
}
/** A stopped song stays stopped: true (and the job now cancelled) when the stored state is a cancel this copy has not seen. */
export function adoptStoredCancel(job: MusicJob): boolean {
  if (job.state === "cancelled" || storedMusicState(job) !== "cancelled") return false;
  job.state = "cancelled"; return true;
}
/** A watcher poll that changed nothing visible: no write and no queue refresh, only the stop guard. A removed job is left alone. */
export function skipUnchangedSave(job: MusicJob): void {
  if (removed.has(job.id)) return;
  adoptStoredCancel(job);
}
/** A stopped song stays stopped: a later write from a watcher or a finishing submit adopts the stored cancel instead of overwriting it. */
export function saveMusicJob(job: MusicJob): void {
  if (removed.has(job.id)) return;
  if (adoptStoredCancel(job)) return;
  job.updatedAt = new Date().toISOString();
  if (job.temporary) { memory.set(job.id, job); return; }
  // A stale copy of a job never wipes word timing the aligner stored after it was read (MUSIC-GEN-20b): the column is written only when this copy has one.
  const { temporary: _temporary, timedWords, ...rest } = job;
  const values = { ...rest, ...(timedWords ? { timedWords } : {}), request: JSON.stringify(job.request), hlc: nextHlc() };
  db.insert(musicJobs).values(values).onConflictDoUpdate({ target: musicJobs.id, set: values }).run();
}
/** Called once nothing can write the job any more (its watcher finished or its submit failed). */
export function forgetRemovedMusicJob(id: string): void { removed.delete(id); }
export function dropMusicJob(job: MusicJob): void {
  // Only a job something may still write (a watcher or a submit in flight) needs the no-resurrection mark; it is cleared when that ends.
  if (watching.has(job.id) || liveJobs.has(job.id)) removed.add(job.id);
  watching.get(job.id)?.abort(); watching.delete(job.id);
  memory.delete(job.id); liveJobs.delete(job.id);
  if (job.fileId) temporarySongs.delete(job.fileId);
  if (job.stackJob && (job.state === "queued" || job.state === "running")) void cancelOrDeleteMusic(job.stackJob);
}
export function pruneMusicJobs(now = Date.now()): void {
  for (const job of memory.values()) if (now - Date.parse(job.createdAt) >= TEMP_MS) dropMusicJob(job);
  for (const [id, song] of temporarySongs) if (now - song.createdAt >= TEMP_MS) temporarySongs.delete(id);
}
/**
 * CONTENT-POLICY-04: a teen or child (by the person's own band; a caller that passes only an id has no band and is an internal one) reaches only the songs the
 * minor lane made. A song made before the person was a minor (a role changed) or by any other path is not theirs to open here.
 */
function hiddenFromMinor(actor: { id: string; role?: string }, job: MusicJob): boolean {
  if (actor.role === undefined || job.request.minor) return false;
  try { return audienceBand(actor as never) !== "adult"; } catch { return true; }
}
export function getMusicJobFor(actor: { id: string; role?: string }, id: string): MusicJob | null {
  pruneMusicJobs();
  const live = memory.get(id) ?? liveJobs.get(id);
  if (live) return live.personId === actor.id && !hiddenFromMinor(actor, live) ? live : null;
  const row = db.select().from(musicJobs).where(and(eq(musicJobs.id, id), eq(musicJobs.personId, actor.id))).get();
  const job = row ? fromRow(row) : null;
  return job && !hiddenFromMinor(actor, job) ? job : null;
}
export function jobsForConversation(actor: { id: string }, conversationId: string, temporary = false): MusicJob[] {
  pruneMusicJobs();
  if (temporary) return [...memory.values()].filter((j) => j.personId === actor.id && j.conversationId === conversationId);
  return db.select().from(musicJobs).where(and(eq(musicJobs.personId, actor.id), eq(musicJobs.conversationId, conversationId))).all().map((r) => liveJobs.get(r.id) ?? fromRow(r));
}
/** The jobs of many conversations of one person in one SELECT, grouped by conversation id (the song list's card previews). */
export function jobsForConversations(actor: { id: string }, conversationIds: string[], temporary = false): Map<string, MusicJob[]> {
  pruneMusicJobs();
  const grouped = new Map<string, MusicJob[]>();
  const ids = new Set(conversationIds);
  if (!ids.size) return grouped;
  const add = (job: MusicJob) => { if (!job.conversationId) return; const list = grouped.get(job.conversationId); if (list) list.push(job); else grouped.set(job.conversationId, [job]); };
  if (temporary) { for (const j of memory.values()) if (j.personId === actor.id && j.conversationId && ids.has(j.conversationId)) add(j); return grouped; }
  for (const r of db.select().from(musicJobs).where(and(eq(musicJobs.personId, actor.id), inArray(musicJobs.conversationId, [...ids]))).all()) add(liveJobs.get(r.id) ?? fromRow(r));
  return grouped;
}
/** The person's own songs, newest first (the Create workspace's list). Stem splits and temporary chat songs are not songs of the list. */
export type PersonJobKind = "any" | "song" | "speech";
export function jobsForPerson(actor: { id: string }, limit = 40, kind: PersonJobKind = "any"): MusicJob[] {
  pruneMusicJobs();
  // The kind lives only in the request JSON; filter it in SQL so the limit counts rows of the requested kind.
  const kindFilter = kind === "song"
    ? [sql`json_extract(${musicJobs.request}, '$.sound') IS NULL AND json_extract(${musicJobs.request}, '$.speech') IS NULL AND COALESCE(json_extract(${musicJobs.request}, '$.takes.index'), 0) <= 0`]
    : kind === "speech" ? [sql`json_extract(${musicJobs.request}, '$.speech') IS NOT NULL`] : [];
  return db.select().from(musicJobs).where(and(eq(musicJobs.personId, actor.id), eq(musicJobs.task, "text2music"), ...kindFilter))
    .orderBy(desc(musicJobs.createdAt), desc(musicJobs.id)).limit(limit).all().map((r) => liveJobs.get(r.id) ?? fromRow(r));
}
export function activeMusicJobsFor(actor: { id: string }): number {
  pruneMusicJobs();
  const ids = new Set([...memory.values(), ...liveJobs.values()].filter((j) => j.personId === actor.id && (j.state === "queued" || j.state === "running")).map((j) => j.id));
  for (const row of db.select({ id: musicJobs.id }).from(musicJobs).where(and(eq(musicJobs.personId, actor.id), inArray(musicJobs.state, ["queued", "running"]))).all()) ids.add(row.id);
  return ids.size;
}
export function musicJobIdsByTurn(actor: { id: string }, turnIds: readonly string[]): Map<string, string> {
  pruneMusicJobs();
  const jobs = [...memory.values()].filter((j) => j.personId === actor.id && j.turnId && turnIds.includes(j.turnId));
  if (turnIds.length) jobs.push(...db.select().from(musicJobs).where(and(eq(musicJobs.personId, actor.id), inArray(musicJobs.turnId, [...turnIds]))).all().map(fromRow));
  const ids = new Map<string, string>();
  for (const job of jobs.sort((a, b) => a.createdAt.localeCompare(b.createdAt))) if (job.turnId && !ids.has(job.turnId)) ids.set(job.turnId, job.id);
  return ids;
}
/** Job state is safe to use as a short factual hint in the owning turn's context. */
export function musicJobStateByTurnId(turnId: string): string | null {
  pruneMusicJobs();
  const live = [...memory.values(), ...liveJobs.values()].find((job) => job.turnId === turnId);
  if (live) return live.state;
  return db.select({ state: musicJobs.state }).from(musicJobs).where(eq(musicJobs.turnId, turnId)).get()?.state ?? null;
}
// Finished Library songs and the metadata their player reads outlive the chat.
// Job turn/conversation ids are provenance without foreign keys, so they can stay.
function deleteUnlessKept(job: MusicJob, fileIsLeaving = false): void {
  // LIBRARY-REVAMP-02: a finished song outlives its chat whether it is pinned or follows the Library's storage rules. When the
  // file itself is being removed (storage rules), only a pinned file keeps its job.
  const file = job.fileId ? db.select().from(attachments).where(eq(attachments.id, job.fileId)).get() : undefined;
  if (file && (file.retention === "kept" || (!fileIsLeaving && isGeneratedFile(file)))) return;
  dropMusicJob(job);
  db.delete(musicJobs).where(eq(musicJobs.id, job.id)).run();
}
export function deleteMusicJobsForTurns(turnIds: string[]): void {
  if (!turnIds.length) return;
  for (const job of [...memory.values(), ...liveJobs.values(), ...db.select().from(musicJobs).where(inArray(musicJobs.turnId, turnIds)).all().map(fromRow)]) if (job.turnId && turnIds.includes(job.turnId)) deleteUnlessKept(job);
}
export function deleteMusicJobsForPerson(personId: string): void {
  for (const job of [...memory.values(), ...liveJobs.values(), ...db.select().from(musicJobs).where(eq(musicJobs.personId, personId)).all().map(fromRow)]) if (job.personId === personId) dropMusicJob(job);
  db.delete(musicJobs).where(eq(musicJobs.personId, personId)).run();
}
export function deleteMusicJobsForConversation(conversationId: string): void {
  for (const job of [...memory.values(), ...liveJobs.values(), ...db.select().from(musicJobs).where(eq(musicJobs.conversationId, conversationId)).all().map(fromRow)]) if (job.conversationId === conversationId) deleteUnlessKept(job);
}
export function dropTemporaryMusicConversation(conversationId: string): void {
  for (const job of [...memory.values(), ...liveJobs.values()]) if (job.temporary && job.conversationId === conversationId) dropMusicJob(job);
}
export function pendingMusicJobs(): MusicJob[] {
  return db.select().from(musicJobs).where(inArray(musicJobs.state, ["queued", "running"])).all().map(fromRow);
}
export function __removedMusicJobCountForTests(): number { return removed.size; }
export function __resetMusicJobsForTests(): void {
  for (const controller of watching.values()) controller.abort();
  watching.clear(); liveJobs.clear(); memory.clear(); temporarySongs.clear(); removed.clear();
}

/** Library expiry targets files, never other jobs of their chat turn. */
export function deleteMusicJobsForFiles(fileIds: readonly string[]): void {
  if (!fileIds.length) return;
  const ids = new Set(fileIds);
  const jobs = [...memory.values(), ...liveJobs.values(), ...db.select().from(musicJobs).where(inArray(musicJobs.fileId, [...fileIds])).all().map(fromRow)];
  for (const job of jobs) if (job.fileId && ids.has(job.fileId)) deleteUnlessKept(job, true);
}
