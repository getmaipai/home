// IMGGEN-HOME-01: where picture jobs live. A temporary or Incognito chat's jobs are memory only (and go with the chat,
// the person or two hours); every other job is a `picture_jobs` row, written only when what the card shows changed.
// No import of lib/attachments here: attachments.ts calls the delete helpers below when a turn, a chat or a person is
// forgotten, so only jobs without kept output go with a deleted chat.
import { createHash } from "node:crypto";
import { isGeneratedFile } from "@/lib/libraryProvenance";

/** MUSIC-LIKE-01: a picture made for something else than a chat card: a song cover, or a made band's portrait or logo (`band:<id>:portrait`). Hidden from the card. */
export type PicturePurpose = "cover" | `band:${string}` | `album:${string}`;
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { attachments, pictureJobs } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import type { PersonRow } from "@/types";
import { StackPicturesError } from "./stack";

export type PictureJobKind = "generate" | "variation" | "edit";
export type PictureJobState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface PictureFile {
  id: string;
  width: number;
  height: number;
  seed: number | null;
  model: string | null;
  steps: number | null;
  ms: number | null;
}

/** What the person asked for, kept on their own job record (never in a log). */
export interface PictureRequest {
  /** Original typed words and the structured prompt brief used by this make. */
  original_prompt?: string;
  prompt_brief?: import("@/lib/media/brief/schema").MediaBrief;
  made_better?: boolean;
  size: string;
  n: number;
  seed: number | null;
  loras: string[];
  /** A variation or an edit starts from this file in the same conversation. */
  source_file_id: string | null;
  audience: "all-ages" | "adult";
  adultLock?: "on" | "off";
  /** IMGGEN-QUALITY-01: which maker made it (absent on a job stored before the choice existed: Quick). */
  quality?: "quick" | "detailed";
  /** TIER-WIRE-01: the resource tier the job is queued at (absent: Standard). The household queue reads it with `requestTier`. */
  tier?: "boost" | "max";
  /** COVER-BACKFILL-01: queued below every request a person makes themselves. */
  lowPriority?: boolean;
  /** TIER-PIC-01: the job ran at a lower level than it was queued at (the level's slot is off, or Max has no model here). `tier` then names the level it really ran at. */
  lowered?: boolean;
  /** TIER-PIC-01: the plain sentence for a Max request that ran at Boost because Max is not on this computer. */
  line?: string;
  /** IMGEDIT-01: an edit of a picture already in this chat. The result is saved as the next version of that picture (so the editor shows Original and Undo), and its source is never changed. */
  edit?: { source_id: string; label: string; method: "instruct" | "tool" };
  /** IMG-SUBJECT-01: ids whose private saved description or references shaped this output. */
  subject_ids?: string[];
  /** TEXT-PIC-05: the exact words the picture must show (only the maker and the spelling check read them). */
  words?: string[];
  /** TEXT-PIC-05: the spelling check's result: `checked` is "no" when the vision model could not read the picture; `missing` lists required words not found on the kept take. */
  wordCheck?: { checked: "yes" | "no"; missing: string[]; takes: number };
  /** TEXT-PIC-05: one plain line shown with the finished picture when the check found misspelled words or could not run. */
  wordsNote?: string;
}

/** The Activity line while a picture is made again to fix its spelling. */
export const SPELLING_PHASE = "Making it again to fix the spelling";

export interface PictureJob {
  id: string;
  personId: string;
  conversationId: string | null;
  turnId: string | null;
  companionId?: string | null;
  purpose?: PicturePurpose | null;
  kind: PictureJobKind;
  state: PictureJobState;
  stackJob: string | null;
  percent: number;
  phase: string | null;
  position: number | null;
  prompt: string;
  request: PictureRequest;
  error: string | null;
  files: PictureFile[];
  temporary: boolean;
  createdAt: string;
  updatedAt: string;
}

/** The plain line a failed picture shows. It says what happened and what to do; the Stack's own sentence is used when it has one. */
export const PICTURE_FAILED_PREFIX = "I couldn't make that picture.";
export const PICTURE_RESTART_LINE = `${PICTURE_FAILED_PREFIX} It stopped when Home restarted. Ask for it again.`;

export function plainFailure(error: unknown): string {
  if (error instanceof StackPicturesError) {
    switch (error.code) {
      case "coding_mode": return "Pictures, videos and songs will be back in a little while. Please try again later.";
      case "queue_full": return `${PICTURE_FAILED_PREFIX} Pictures have a full line right now. Try again in a minute.`;
      case "no_memory": return `${PICTURE_FAILED_PREFIX} Paused: this computer is low on memory. Close big apps, or try again in a minute.`;
      case "not_installed": case "unsupported": return `${PICTURE_FAILED_PREFIX} No picture model is installed on this computer yet. An admin can add one in Settings, AI and media, AI and models.`;
      case "unreachable": case "no_stack": return `${PICTURE_FAILED_PREFIX} Pictures are not ready yet. Try again in a few minutes.`;
      case "lora_not_allowed": return `${PICTURE_FAILED_PREFIX} That style isn't available for this request. Choose another style or leave it out.`;
      case "unknown_lora": case "wrong_base_model": return `${PICTURE_FAILED_PREFIX} That style isn't available any more. Choose another or leave it out.`;
      default: return `${PICTURE_FAILED_PREFIX} ${trimSentence(error.message)} Try again or change the request.`;
    }
  }
  return `${PICTURE_FAILED_PREFIX} Something went wrong while making it. Try again or change the request.`;
}
function trimSentence(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "Something went wrong while making it.";
  return /[.!?]$/.test(clean) ? clean.slice(0, 240) : `${clean.slice(0, 240)}.`;
}

// ---------------------------------------------------------------- store

/** Jobs of a temporary or Incognito chat: memory only. */
const memory = new Map<string, PictureJob>();
/** DB-backed jobs being made now. The watcher, a Stop and a read all see this one object, so a stop is never overwritten by a poll. */
const live = new Map<string, PictureJob>();
const lastSaved = new Map<string, string>();
const TEMP_MAX_AGE_MS = 2 * 60 * 60 * 1000;

type Row = typeof pictureJobs.$inferSelect;
function fromRow(row: Row): PictureJob {
  return {
    id: row.id, personId: row.personId, conversationId: row.conversationId, turnId: row.turnId, companionId: row.companionId, purpose: row.purpose as PicturePurpose | null, kind: row.kind as PictureJobKind, state: row.state as PictureJobState,
    stackJob: row.stackJob, percent: row.percent, phase: row.phase, position: row.position, prompt: row.prompt, request: JSON.parse(row.request) as PictureRequest,
    error: row.error, files: JSON.parse(row.files) as PictureFile[], temporary: false, createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}

function signature(job: PictureJob): string {
  return `${job.state}|${job.percent}|${job.phase}|${job.position}|${job.error}|${job.stackJob}|${job.files.map((f) => f.id).join(",")}|${createHash("sha1").update(JSON.stringify(job.request)).digest("hex")}`;
}

/** Writes the job when what the card shows changed (a poll that saw the same thing writes nothing). */
export function saveJob(job: PictureJob): void {
  if (job.temporary) {
    const now = Date.now();
    for (const [id, other] of memory) if (now - new Date(other.createdAt).getTime() > TEMP_MAX_AGE_MS) memory.delete(id);
    job.updatedAt = new Date().toISOString();
    memory.set(job.id, job);
    return;
  }
  const sig = signature(job);
  if (lastSaved.get(job.id) === sig) return;
  lastSaved.set(job.id, sig);
  job.updatedAt = new Date().toISOString();
  const values = {
    personId: job.personId, conversationId: job.conversationId, turnId: job.turnId, companionId: job.companionId ?? null, purpose: job.purpose ?? null, kind: job.kind, state: job.state, stackJob: job.stackJob, percent: job.percent,
    phase: job.phase, position: job.position, prompt: job.prompt, request: JSON.stringify(job.request), error: job.error, files: JSON.stringify(job.files), updatedAt: job.updatedAt, hlc: nextHlc(),
  };
  db.insert(pictureJobs).values({ id: job.id, createdAt: job.createdAt, ...values }).onConflictDoUpdate({ target: pictureJobs.id, set: values }).run();
}

export function markLive(job: PictureJob): void { if (!job.temporary) live.set(job.id, job); }
export function markSettled(job: PictureJob): void { live.delete(job.id); lastSaved.delete(job.id); }

/** The job object to use: the live one while it is being made, else the stored row. */
function resolve(id: string): PictureJob | null {
  const mem = memory.get(id) ?? live.get(id);
  if (mem) return mem;
  const row = db.select().from(pictureJobs).where(eq(pictureJobs.id, id)).get();
  return row ? fromRow(row) : null;
}

/** A job by id for its owner only: nobody sees another person's pictures, a parent included. */
export function getPictureJob(actor: PersonRow, id: string): PictureJob | null {
  const job = resolve(id);
  return job && job.personId === actor.id ? job : null;
}

/** Every job of one turn in creation order: the first picture and the variations made from it. */
export function pictureJobsForTurn(actor: PersonRow, turnId: string): PictureJob[] {
  const jobs = new Map<string, PictureJob>();
  for (const job of [...memory.values(), ...live.values()]) if (job.turnId === turnId && job.personId === actor.id) jobs.set(job.id, job);
  for (const row of db.select().from(pictureJobs).where(and(eq(pictureJobs.turnId, turnId), eq(pictureJobs.personId, actor.id))).all()) if (!jobs.has(row.id)) jobs.set(row.id, fromRow(row));
  return [...jobs.values()].filter((job) => !job.purpose).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The first job id of each of these turns, for the history list (one query). */
export function pictureJobIdsByTurn(actor: PersonRow, turnIds: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (turnIds.length === 0) return out;
  const firstAt = new Map<string, string>();
  const note = (turnId: string, id: string, at: string) => { const seen = firstAt.get(turnId); if (seen === undefined || at < seen) { firstAt.set(turnId, at); out.set(turnId, id); } };
  for (const job of memory.values()) if (!job.purpose && job.turnId && turnIds.includes(job.turnId) && job.personId === actor.id) note(job.turnId, job.id, job.createdAt);
  const rows = db.select({ purpose: pictureJobs.purpose, id: pictureJobs.id, turnId: pictureJobs.turnId, createdAt: pictureJobs.createdAt }).from(pictureJobs).where(and(eq(pictureJobs.personId, actor.id), inArray(pictureJobs.turnId, [...turnIds]))).all();
  for (const row of rows) if (!row.purpose && row.turnId) note(row.turnId, row.id, row.createdAt);
  return out;
}

/** Every picture job being made right now, wherever it lives (memory only for a temporary chat, the live object, or a stored row), for the sweeps that stop jobs. */
export function unfinishedJobs(): PictureJob[] {
  const jobs = new Map<string, PictureJob>();
  for (const job of [...memory.values(), ...live.values()]) if (job.state === "queued" || job.state === "running") jobs.set(job.id, job);
  for (const row of db.select().from(pictureJobs).where(inArray(pictureJobs.state, ["queued", "running"])).all()) {
    if (jobs.has(row.id)) continue;
    try { jobs.set(row.id, fromRow(row)); } catch { /* unreadable rows are failed by the boot sweep */ }
  }
  return [...jobs.values()];
}

/** Unfinished stored jobs, for the boot-time resume. */
export function unfinishedStoredJobs(): PictureJob[] {
  const jobs: PictureJob[] = [];
  for (const row of db.select().from(pictureJobs).where(inArray(pictureJobs.state, ["queued", "running"])).all()) {
    try { jobs.push(fromRow(row)); } catch { /* unreadable rows are failed by the boot sweep */ }
  }
  return jobs;
}

/** Fails unfinished database rows whose stored JSON cannot be read. */
export function failUnreadableUnfinishedRows(): number {
  let count = 0;
  const error = `${PICTURE_FAILED_PREFIX} It did not finish. Try again.`;
  for (const row of db.select().from(pictureJobs).where(inArray(pictureJobs.state, ["queued", "running"])).all()) {
    try { fromRow(row); } catch {
      db.update(pictureJobs).set({ state: "failed", error, updatedAt: new Date().toISOString() }).where(eq(pictureJobs.id, row.id)).run();
      count++;
    }
  }
  return count;
}

// ---------------------------------------------------------------- forgetting

/** A turn is deleted (or expires): jobs with kept Library output survive.
 * Job turn/conversation ids have no foreign keys and stay as provenance. */
export function deletePictureJobsForTurns(turnIds: readonly string[]): void {
  if (turnIds.length === 0) return;
  // LIBRARY-REVAMP-02: a generated picture outlives its chat (kept, or following the Library's storage rules), so the
  // job that names it (prompt, files) stays while any of its files still has a record.
  const stored = new Set(db.select({ id: attachments.id, retention: attachments.retention, origin: attachments.origin, provenance: attachments.provenance }).from(attachments).all().filter((row) => row.retention === "kept" || isGeneratedFile(row)).map((row) => row.id));
  const survives = (job: PictureJob) => job.files.some((file) => stored.has(file.id));
  for (const row of db.select().from(pictureJobs).where(inArray(pictureJobs.turnId, [...turnIds])).all()) {
    if (!survives(fromRow(row))) db.delete(pictureJobs).where(eq(pictureJobs.id, row.id)).run();
  }
  for (const [id, job] of memory) if (job.turnId && turnIds.includes(job.turnId) && !survives(job)) memory.delete(id);
  for (const [id, job] of live) if (job.turnId && turnIds.includes(job.turnId) && !survives(job)) live.delete(id);
}

/** A person is forgotten or deleted: every job of theirs goes. */
export function deletePictureJobsForPerson(personId: string): void {
  db.delete(pictureJobs).where(eq(pictureJobs.personId, personId)).run();
  for (const [id, job] of memory) if (job.personId === personId) memory.delete(id);
  for (const [id, job] of live) if (job.personId === personId) live.delete(id);
}

/** A temporary chat ends: its jobs (memory only) go. */
export function dropTemporaryPictureJobs(conversationId: string): void {
  for (const [id, job] of memory) if (job.conversationId === conversationId) memory.delete(id);
}
export function dropTemporaryPictureJobsForPerson(personId: string): void {
  for (const [id, job] of memory) if (job.personId === personId) memory.delete(id);
}

/** Test-only. */
export function __clearPictureStoreForTests(): void {
  memory.clear();
  live.clear();
  lastSaved.clear();
}

/** Remove only jobs for expired files, preserving batches with kept output. */
export function deletePictureJobsForFiles(fileIds: readonly string[]): void {
  if (!fileIds.length) return;
  const ids = new Set(fileIds);
  const files = db.select({ id: attachments.id, retention: attachments.retention }).from(attachments).all();
  const survivors = new Set(files.filter((row) => row.retention === "kept" || !ids.has(row.id)).map((row) => row.id));
  const remove = (job: PictureJob) => job.files.some((file) => ids.has(file.id)) && !job.files.some((file) => survivors.has(file.id));
  for (const row of db.select().from(pictureJobs).all()) if (remove(fromRow(row))) db.delete(pictureJobs).where(eq(pictureJobs.id, row.id)).run();
  for (const store of [memory, live]) for (const [id, job] of store) if (remove(job)) { store.delete(id); lastSaved.delete(id); }
}
