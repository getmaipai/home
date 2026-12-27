// Home owns the card and the files; the Stack owns generation. Temporary requests and audio never touch disk.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { db } from "@/db";
import { attachments, conversationTurns, musicJobs, people } from "@/db/schema";
import { attachmentFilePath, createAttachment, purgeFileRecord, readAttachment, readAttachmentForConversation, registerTemporaryMedia, removeFileBlobs } from "@/lib/attachments";
import { checkStorageCap } from "@/lib/storage/usage";
import { newFileId, newMusicJobId } from "@/lib/id";
import type { PersonRow } from "@/types";
import { cancelOrDeleteMusic, cancelOrDeleteSound, fetchSound, getSoundJob, submitSound, deleteStemsJob, deleteVoiceConvertJob, musicBody, fetchSong, getMusicJob, StackMusicError, submitMusic, type MusicBody, type StackSong, submitStems, getStemsJob, fetchStem, type StackStem, stemsAvailable, submitVoiceConvert, getVoiceConvertJob, fetchConverted } from "./stack";
import { betterTake, needsRetake, wordsHeardShare } from "./lyricMatch";
import { fallbackSongTitle } from "./songTitle";
import { MUSIC_NOTE, generationOf, type GenerationProvenance, type MusicJob, type MusicRequest, type MusicTask } from "./types";
import { musicEngineStatus, musicEngineStatusForMinor } from "./ready";
import { partsDoneLine, prepareMusicEdit } from "./tool";
import { sungLyricsFromLrc } from "./sections";
import { startSongCover } from "./cover";
import { startWordTiming } from "./timedWords";
import { modelStampFor } from "./models";
import { provenanceFor } from "./commercial";
import { genreCheck } from "./genreCheck";
import { audioSeconds } from "./audioProbe";
import { m4aSeconds } from "./m4a";
import { mixMusicParts } from "./mixParts";
import { shapeSoundM4a } from "./soundAudio";
import { readClonedVoiceClip } from "@/lib/clonedVoices";
import { MUSIC_HELD_WORDS_LINE, musicProtections, refuseMusicPrompt } from "./policy";
import { SONG_CHECK_DOWN_LINE, songLaneFor } from "./sungCheck";
import { guardMinorSongJob, refundChildSong } from "./minorSong";
import { attachKid, markKidWithheld, releaseKid } from "@/lib/pictures/lane";
import { musicJobLockState } from "./lock";
import { jobQueueCopy } from "@/lib/jobQueueCopy";
import { passForPerson } from "@/lib/filter/pass";
import { slotRun } from "@/lib/tiers";
import { requestTier, refreshHouseholdQueue, registerStandingQueueProvider, releaseHouseholdQueue, requeueAfterCritical, holdMaxAfterMemoryRefusal, type QueueJob, PERSISTED_HOLDS, type PersistedHold } from "@/lib/jobs/householdQueue";
import { activeMusicJobsFor, dropMusicJob, dropTemporaryMusicConversation, getMusicJobFor, jobsForConversation, jobsForConversations, jobsForPerson, forgetRemovedMusicJob, liveJobs, memory, pendingMusicJobs, pruneMusicJobs, saveMusicJob as persistMusicJob, skipUnchangedSave, temporarySongs, watching } from "./store";
import { resumeSpeechJob } from "@/lib/speechJobs";
import { resumeScoreJob } from "@/lib/scoreJobs";
export { getMusicJobFor, jobsForConversation, jobsForPerson, musicJobIdsByTurn, __resetMusicJobsForTests } from "./store";
export type { MusicJob, MusicRequest } from "./types";

let POLL_MS = 1000;
export function __setMusicPollMsForTests(ms: number | null): void { POLL_MS = ms ?? 1000; }
const starting = new Set<string>();
/** MP-07: a sound the Stack's sound-effects model makes goes through the sound routes; everything else about the job is the music job's. */
const isSfx = (job: MusicJob): boolean => job.request.sound?.engine === "sfx";
const dropStackJob = (job: MusicJob, id: string): Promise<void> => isSfx(job) ? cancelOrDeleteSound(id) : cancelOrDeleteMusic(id);
function saveMusicJob(job: MusicJob): void { persistMusicJob(job); refreshHouseholdQueue(); }
registerStandingQueueProvider(() => {
  const jobs = new Map<string, MusicJob>();
  for (const job of [...memory.values(), ...liveJobs.values()]) if (["queued", "running"].includes(job.state) && !job.request.effect && !job.request.speech && !job.request.score) jobs.set(job.id, job);
  for (const job of pendingMusicJobs()) if (!jobs.has(job.id) && !job.request.effect && !job.request.speech && !job.request.score) jobs.set(job.id, job);
  return [...jobs.values()].map((job) => {
    const request = job.request as MusicRequest & { memoryRequeues?: number };
    const phaseHold = PERSISTED_HOLDS.find((reason) => job.stage === `held:${reason}`) as QueueJob["riseReason"] | undefined;
    const queued: QueueJob = { id: job.id, personId: job.personId, jobClass: "other", category: "music", tier: requestTier(job.request), state: job.state === "running" ? "running" : "queued", createdAt: job.createdAt,
      position: job.position, estimateSeconds: job.etaSeconds, riseReason: phaseHold, typicalSeconds: job.request.sound?.engine === "sfx" ? 20 : 180, headOfClass: (request.memoryRequeues ?? 0) > 0 };
    return { job: queued, stackWaiting: job.state === "queued" && !!job.stackJob,
      applyFit: (fit) => { (job.request as { profile?: unknown }).profile = fit.profile; saveMusicJob(job); },
      lowerToStandard: (note) => { delete (job.request as { tier?: unknown }).tier; Object.assign(job.request as object, { waited_note: note }); saveMusicJob(job); },
      stop: job.state === "running" ? async () => { const owner = db.select().from(people).where(eq(people.id, job.personId)).get(); if (owner) await cancelMusicJob(owner as PersonRow, job.id); } : undefined,
      release: job.state === "queued" && !job.stackJob ? () => releaseMusic(job) : undefined,
      save: () => { job.position = queued.position ?? null; if (queued.riseReason && PERSISTED_HOLDS.includes(queued.riseReason)) job.stage = `held:${queued.riseReason}`; else if (job.stage?.startsWith("held:")) job.stage = "queued"; persistMusicJob(job); } };
  });
});
/**
 * TIER-HOME-04: the Stack body of a song at the level it was queued at, with that level's saved slot read now (`slotRun`, lib/tiers.ts). A level
 * switched off since the song was queued is sent at Standard (the Quick maker, no tier). The music engine has one model, so the slot's model is
 * not sent; its options are not read by the engine (`SLOT_OPTIONS_READ`, shared/tierSlotOptions.ts).
 */
export function slotBodyFor(job: MusicJob, base: Omit<MusicBody, "timeout_ms">): Omit<MusicBody, "timeout_ms"> {
  const body = { ...base }; delete body.tier;
  if (body.task === "edit") return body;
  const owner = db.select().from(people).where(eq(people.id, job.personId)).get() as PersonRow | undefined;
  const run = slotRun("music", requestTier(job.request), owner ? passForPerson(owner) : "child");
  // A level switched off since the song was queued is made at the level below it (Max to Boost, then Standard); the request records what it really ran as.
  if (run.lowered) { const quality = run.tier === "standard" ? "quick" : "detailed"; body.quality = quality; const request = job.request as { quality?: string; tier?: string }; request.quality = quality; request.tier = run.tier; }
  if (run.tier === "boost" || run.tier === "max") body.tier = run.tier;
  return body;
}
/** The bytes of a queued job's source song, read from the stored file at release time (the job row holds only a reference and the hash). Null when the file is gone, locked, or no longer the file that was hashed. */
async function loadStoredSource(job: MusicJob, actor: PersonRow): Promise<string | null> {
  const stored = (job.request as MusicRequest & { stackBody?: QueuedMusicBody }).stackBody;
  const ref = stored?.source_ref;
  if (!ref) return stored?.source ?? null;
  let read: { bytes: Uint8Array; sha256: string } | null = null;
  try {
    if (stored.origin === "owned_file") { const owned = readOwnedAudioBytes(actor, ref.fileId); read = owned.ok ? owned : null; }
    else { const source = ref.jobId ? getMusicJobFor(actor, ref.jobId) : null; read = source ? readMusicFile(actor, source, ref.fileId) : null; }
  } catch { read = null; }
  if (!read || (stored.source_sha256 !== undefined && read.sha256 !== stored.source_sha256)) return null;
  return Buffer.from(read.bytes).toString("base64");
}
/** The sung-word check is asked for only when the Stack says it can do it; a Stack without it would fail the song outright. */
async function withCheckIfAvailable(body: Omit<MusicBody, "timeout_ms">, job?: MusicJob): Promise<Omit<MusicBody, "timeout_ms">> {
  if (job?.request.minor) {
    // MUSIC-GEN-15: a teen's or child's song is never made without the sung-word check. The check is not dropped when the Stack cannot do it and
    // the song is not made unchecked. An instrumental is checked too: it should transcribe to nothing, and any word heard in it withholds it.
    // Read fresh (at most 30 s old, a failed read is "not ready"): after a Stack rollback a cached "ready" must not claim the check is still there.
    const status = (await musicEngineStatusForMinor())?.transcribe;
    // A new song's Stack that does not say it hears instrumentals would answer a minor's instrumental with an empty transcript, unheard: no song is made on it.
    if (status?.available === true && (body.task !== "text2music" || status.instrumental === true)) return { ...body, transcribe: true, ...(body.task === "text2music" ? { transcribe_instrumental: true } : {}) };
    throw new StackMusicError(503, "check_unavailable");
  }
  if (!body.transcribe) return body;
  if (job?.request.unchecked) { const { transcribe: _skip, ...plain } = body; return plain; }
  if ((await musicEngineStatus())?.transcribe?.available === true) return body;
  const { transcribe: _drop, ...rest } = body;
  return rest;
}
async function releaseMusic(job: MusicJob): Promise<void> {
  if (job.state !== "queued" || job.stackJob) return;
  try {
    const storedBody = (job.request as MusicRequest & { stackBody?: QueuedMusicBody }).stackBody;
    const partsJob = !!job.request.parts;
    const actor = db.select().from(people).where(eq(people.id, job.personId)).get();
    if (!actor) { fail(job, "lost_job"); return; }
    const sourceTask = job.task === "stems" || partsJob;
    const editTask = !sourceTask && !isSfx(job) && !!storedBody && storedBody.task !== "text2music";
    let source = "";
    if (sourceTask || editTask) {
      const loaded = await loadStoredSource(job, actor);
      if (loaded === null) { fail(job, "source_not_made_here"); return; }
      source = loaded;
    }
    const { source_ref: _ref, source: _legacy, ...rest } = storedBody ?? ({} as QueuedMusicBody);
    const submitted = sourceTask
      ? { job: await submitStems(source, storedBody?.source_sha256 ?? "", storedBody?.origin, storedBody?.stem_model), done: null }
      : isSfx(job) ? await submitSound({ prompt: job.request.description, seconds: job.request.seconds, ...(job.request.seed !== undefined ? { seed: job.request.seed } : {}), timeout_ms: 1 })
      : await submitMusic({ ...slotBodyFor(job, await withCheckIfAvailable(storedBody ? (editTask ? { ...rest, source } : rest) as Omit<MusicBody, "timeout_ms"> : musicBody(job.request, "text2music"), job)), timeout_ms: 1 });
    if (job.state !== "queued" || !liveJobs.has(job.id)) { void dropStackJob(job, submitted.job); return; }
    job.stackJob = submitted.job;
    if (storedBody) delete storedBody.source;
    saveMusicJob(job);
    void watch(job, actor, submitted.done);
    // A minor's cover waits until the song has passed the sung-word check (finish), so a withheld song leaves no cover behind.
    if (job.task !== "stems" && !job.request.minor) void startSongCover(actor, job).catch((error) => logFollowUp("cover", job, error));
  } catch (error) { if (error instanceof StackMusicError && (error.code === "queue_full" || (error.code === "no_memory" && holdMaxAfterMemoryRefusal(job.request)))) { job.stage = "queued"; persistMusicJob(job); return; } fail(job, error instanceof StackMusicError ? error.code : "failed"); }
}
export function plainMusicFailure(code: string): string {
  if (code === "voice_swap") return "The voice could not be changed. Try again in a minute.";
  if (code === "stems_unavailable") return "The stems could not be made. Try again in a minute.";
  if (code === "stems_failed") return "The stems could not be made. Try again in a minute.";
  const prefix = "I couldn't make that song.";
  switch (code) {
    case "held_words": return MUSIC_HELD_WORDS_LINE;
    case "coding_mode": return "Pictures, videos and songs will be back in a little while. Please try again later.";
    case "already_making": return "You already have a song being made. Wait for it to finish, or stop it first.";
    case "storage_full": return `${prefix} Your storage is full. Delete some files in Settings, System, Storage and backups, then try again.`;
    case "no_memory": return `${prefix} ${jobQueueCopy("failed_memory", "low_memory_failure", null, null, "adult")}`;
    case "not_installed": return `${prefix} No music model is installed. An admin can add one in Settings, AI and media, AI and models.`;
    case "not_available_on_this_computer": return `${prefix} This computer can't run the music model. Try on a computer that can.`;
    case "source_not_made_here": return "I can only edit a song made here in this chat. Ask me to make one first.";
    case "bad_range": return `${prefix} That part is outside the song. Give the start and end in seconds.`;
    case "too_long": return `${prefix} That song is too long for this computer. Ask for a shorter one.`;
    case "timeout": return `${prefix} It took longer than expected. Try again, or ask for a shorter song.`;
    default: return `${prefix} The song did not finish. Try again or change the request.`;
  }
}
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms); signal.addEventListener("abort", done, { once: true });
  });
}
/** Where the source song of a queued edit or split lives. The job row keeps this and the hash, never the audio; `releaseMusic` reads the bytes when the Stack request is built. */
export type MusicSourceRef = { fileId: string; jobId?: string };
export type QueuedMusicBody = Omit<MusicBody, "timeout_ms"> & { source_ref?: MusicSourceRef };
export interface StartMusicInput {
  actor: PersonRow; conversationId: string; turnId: string; companionId?: string | null; temporary: boolean; task: MusicTask;
  request: MusicRequest; body: QueuedMusicBody; parentFileId?: string | null;
}
/** Shared bytes and Stack body for both the edit_music tool and the song card's stems action. */
export async function prepareStemsJob(actor: PersonRow, source: MusicJob): Promise<{ ok: true; task: "stems"; request: MusicRequest; body: QueuedMusicBody } | { ok: false; status: 422 | 503; line: string }> {
  if (!await stemsAvailable("adult")) return { ok: false, status: 503, line: plainMusicFailure("stems_unavailable") };
  if (source.task === "stems" || !source.fileId) return { ok: false, status: 422, line: "A stem cannot be split again. Choose a song instead." };
  const file = readMusicFile(actor, source, source.fileId);
  if (!file) return { ok: false, status: 422, line: plainMusicFailure("source_not_made_here") };
  const plan = prepareMusicEdit(source, { track: source.fileId, change: "stems" });
  if (!plan.ok) return { ok: false, status: 422, line: plan.line };
  plan.body.source_ref = { jobId: source.id, fileId: source.fileId };
  plan.body.source_sha256 = file.sha256;
  plan.body.task = "edit";
  return { ok: true, task: "stems", request: plan.request, body: plan.body };
}
/** TIER-STEMS-02b: an audio file in the person's own Library. Only theirs, never a song made here (that has its own card) and never a file shared with them. The bytes go to the local Stack and nowhere else. */
export const OWNED_STEMS_MAX_BYTES = 40 * 1024 * 1024;
type OwnedAudioBytes = { ok: true; row: typeof attachments.$inferSelect; bytes: Uint8Array; sha256: string } | { ok: false; reason: "missing" | "generated" | "large" | "unreadable" };
type OwnedAudioRead = { ok: true; row: typeof attachments.$inferSelect; bytes: Uint8Array; sha256: string; seconds: number } | { ok: false; reason: "missing" | "generated" | "large" | "unreadable" };
/** Shared ownership, media, size and local-read check for the owned-audio tools (synchronous; no length probe). */
function readOwnedAudioBytes(actor: PersonRow, fileId: string): OwnedAudioBytes {
  const row = db.select().from(attachments).where(and(eq(attachments.id, fileId), eq(attachments.ownerPersonId, actor.id), isNull(attachments.deletedAt))).get();
  if (!row || !row.mediaType.startsWith("audio/")) return { ok: false, reason: "missing" };
  if (generationOf(row.provenance)) return { ok: false, reason: "generated" };
  if (row.size > OWNED_STEMS_MAX_BYTES) return { ok: false, reason: "large" };
  const read = readAttachment(actor, fileId);
  if (!read.ok) return { ok: false, reason: "unreadable" };
  return { ok: true, row, bytes: read.value.bytes, sha256: read.value.record.sha256 };
}
/** The owned-audio check plus the file's length in seconds (the async probe runs through the shared ffmpeg runner). */
async function readOwnedAudio(actor: PersonRow, fileId: string): Promise<OwnedAudioRead> {
  const read = readOwnedAudioBytes(actor, fileId);
  if (!read.ok) return read;
  const seconds = Math.min(720, Math.max(10, Math.round(await audioSeconds(read.bytes) ?? read.row.size / 16_000)));
  return { ...read, seconds };
}
/** Made-here songs in this conversation, or a non-generated audio file owned by this person. */
export async function resolveSongSource(actor: PersonRow, track: string, conversationId: string, temporary = false): Promise<MusicJob | null> {
  const made = sourceMusicJob(actor, conversationId, track, temporary);
  if (made || track === "latest") return made;
  const owned = await readOwnedAudio(actor, track);
  if (!owned.ok) return null;
  const now = new Date().toISOString();
  return { id: `upload-${track}`, personId: actor.id, conversationId, turnId: null, task: "trim",
    request: { description: "", title: "Audio file", instrumental: false, seconds: owned.seconds, ownedFile: true },
    stackJob: null, state: "done", stage: null, progress: 1, etaSeconds: null, position: null, errorCode: null, errorLine: null,
    fileId: track, parentFileId: null, coverJobId: null, coverFileId: null, seed: null, durationS: owned.seconds, lrc: null,
    chosenAt: now, createdAt: now, updatedAt: now, temporary: false };
}
export async function prepareOwnedStemsJob(actor: PersonRow, fileId: string, model?: string): Promise<{ ok: true; request: MusicRequest; body: QueuedMusicBody; name: string } | { ok: false; status: 404 | 413 | 422 | 503; line: string }> {
  const owned = await readOwnedAudio(actor, fileId);
  if (!owned.ok) {
    if (owned.reason === "generated") return { ok: false, status: 422, line: "That song was made in a chat. Open it there and choose Stems." };
    if (owned.reason === "large") return { ok: false, status: 413, line: "That file is too big to split. Try one under 40 MB." };
    return { ok: false, status: 404, line: "That file isn't available any more." };
  }
  if (!await stemsAvailable("adult")) return { ok: false, status: 503, line: plainMusicFailure("stems_unavailable") };
  const name = (owned.row.name ?? "Audio file").replace(/\.[A-Za-z0-9]{1,5}$/, "").trim().slice(0, 80) || "Audio file";
  return { ok: true, name,
    request: { description: "", instrumental: false, seconds: owned.seconds, title: name, ownedFile: true },
    body: { task: "edit", caption: "", duration_s: owned.seconds, source_sha256: owned.sha256, origin: "owned_file", source_ref: { fileId }, ...(model ? { stem_model: model } : {}) } };
}
export async function startMusicJob(input: StartMusicInput): Promise<MusicJob> {
  // The row never holds audio: a body carries a source_ref and the bytes are read from the stored file at release.
  if ((input.body as { source?: unknown }).source !== undefined) throw new StackMusicError(500, "bad_source");
  if (input.task === "text2music") {
    if (typeof input.request.description !== "string") throw new StackMusicError(422, "bad_description");
    // The persisted request is authoritative. Keep the submitted caption in sync with it.
    input.body.caption = input.request.description;
  }
  // AUDIO-TITLE-01: an untitled new song gets a real title from its lyrics or description before the refusal check screens it.
  if (input.task === "text2music" && !input.request.sound && !input.request.score && !input.request.speech && !input.request.ownedFile && !input.request.title?.trim()) {
    input.request.title = fallbackSongTitle(input.request);
  }
  // MUSIC-GEN-22: a minor's body carries exactly the words the guard checks (the stored request): lyrics, title and instrumental follow it too, never a body that says something else (after the fallback title, so it is in the body too).
  if (input.request.minor && input.task === "text2music") {
    const { lyrics, title, instrumental } = input.request;
    if (lyrics !== undefined) input.body.lyrics = lyrics; else delete input.body.lyrics;
    if (!input.request.sound && title?.trim()) input.body.title = title.trim().slice(0, 200); else delete input.body.title;
    input.body.instrumental = instrumental;
  }
  // Charge storage before admission, then check actual bytes again when saving. Temporary audio is memory only.
  const cap = checkStorageCap(input.actor.role, input.actor.id, Math.ceil(input.request.seconds * 32_000));
  if (!cap.ok) throw new StackMusicError(403, "storage_full");
  if (refuseMusicPrompt([input.request.description, input.request.lyrics, input.request.written_lyrics, input.request.title, input.request.key, input.request.language].join(" "))) throw new StackMusicError(422, "minor_sexual");
  if (starting.has(input.actor.id) || activeMusicJobsFor(input.actor)) throw new StackMusicError(429, "already_making");
  const priorAt = jobsForConversation(input.actor, input.conversationId, input.temporary).reduce((at, j) => Math.max(at, Date.parse(j.chosenAt ?? j.createdAt)), 0);
  const now = new Date(Math.max(Date.now(), priorAt + 1)).toISOString();
  const job: MusicJob = {
    id: newMusicJobId(), personId: input.actor.id, conversationId: input.conversationId, turnId: input.turnId, companionId: input.companionId ?? null, task: input.task, request: input.request,
    stackJob: null, state: "queued", stage: "queued", progress: 0, etaSeconds: null, position: null,
    coverJobId: null, coverFileId: null, errorCode: null, errorLine: null, fileId: null, parentFileId: input.parentFileId ?? null,
    seed: null, durationS: null, lrc: null, timedWords: null, chosenAt: null, createdAt: now, updatedAt: now, temporary: input.temporary,
  };
  starting.add(input.actor.id);
  // MUSIC-GEN-22: a teen's or child's job must have been made ready (rewrite, floors, Quick) and takes a child's allowance; an adult's job passes untouched.
  let kidSlot: string | null = null;
  try { kidSlot = (await guardMinorSongJob(input, input.request.minor?.edit && input.parentFileId ? sourceMusicJob(input.actor, input.conversationId, input.parentFileId, input.temporary) : null)).reservation; } catch (error) { starting.delete(input.actor.id); throw error; }
  (job.request as MusicRequest & { stackBody?: QueuedMusicBody }).stackBody = input.body;
  // Reserve before the network await: forgetting the turn during submit can abort admission too.
  liveJobs.set(job.id, job);
  try {
    saveMusicJob(job);
    attachKid(kidSlot, job.id);
    void releaseHouseholdQueue();
    return job;
  } catch (error) { releaseKid(kidSlot); liveJobs.delete(job.id); forgetRemovedMusicJob(job.id); throw error; }
  finally { starting.delete(input.actor.id); }
}

/** A sound's failure line says "sound", never "song", wherever the shared song wording is reused. */
export const soundWording = (line: string): string => line.replace(/\bsongs?\b/g, (word) => (word === "songs" ? "sounds" : "sound"));

/** MP-07: what a failed sound from the sound-effects model says, in the person's terms. Other codes fall back to the song wording. */
export function plainSoundFailure(code: string): string {
  const prefix = "I couldn't make that sound.";
  switch (code) {
    case "not_installed": return `${prefix} The sound effects model is not installed. An admin can add it in Settings, AI and media, AI and models.`;
    case "licence_required": return `${prefix} An admin needs to accept the sound effects model's licence in Settings, AI and media, AI and models first.`;
    case "silent": return `${prefix} The model made silence. Try describing the sound differently.`;
    case "bad_range": case "too_long": return `${prefix} Ask for a length from 1 to 47 seconds and a shorter description.`;
    case "queue_full": return `${prefix} Other sounds are waiting. Try again when one finishes.`;
    case "out_of_memory": return `${prefix} The computer ran out of memory. Try again in a minute.`;
    case "timeout": return `${prefix} It took longer than expected. Try a shorter sound.`;
    case "no_memory": case "storage_full": case "coding_mode": case "already_making": return soundWording(plainMusicFailure(code));
    default: return `${prefix} It did not finish. Try again or change the description.`;
  }
}
function fail(job: MusicJob, code: string): void { refundChildSong(job); job.state = "failed"; job.errorCode = code; job.errorLine = job.request.minor && (code === "transcript_unavailable" || code === "check_unavailable") ? SONG_CHECK_DOWN_LINE : job.request.voiceSwap ? plainMusicFailure("voice_swap") : job.request.parts || job.task === "stems" ? plainMusicFailure("stems_failed") : job.request.sound?.engine === "sfx" ? plainSoundFailure(code) : job.request.sound ? soundWording(plainMusicFailure(code)) : plainMusicFailure(code); saveMusicJob(job); }
const stopped = (job: MusicJob): boolean => job.state === "cancelled";
/** A best-effort follow-up (cover, word timing, next take) that failed: log the job id and the code only, never the prompt, lyrics or bytes. Never throws. */
function logFollowUp(what: string, job: MusicJob, error: unknown): void {
  try { console.warn(`[music] ${what} failed for job ${job.id}: ${error instanceof StackMusicError ? error.code : "failed"}`); } catch { /* logging never throws */ }
}
/** The next take of a multi-take request could not start: log it and record why on this take's request, so the card can say so. */
function stopTakes(job: MusicJob, error: unknown): void {
  logFollowUp("next take", job, error);
  const takes = job.request.sound?.takes ?? job.request.takes;
  if (!takes) return;
  try {
    job.request.takesStopped = { code: error instanceof StackMusicError ? error.code : "failed", took: takes.index + 1, wanted: takes.total };
    saveMusicJob(job);
  } catch (saveError) { logFollowUp("take note", job, saveError); }
}
async function watch(job: MusicJob, actor: PersonRow, early: StackSong[] | null = null): Promise<void> {
  if (!job.stackJob || watching.has(job.id)) return;
  const controller = new AbortController(); watching.set(job.id, controller);
  const deadline = Date.now() + 25 * 60 * 1000;
  try {
    if (early && await finish(job, actor, early, controller.signal) !== false) return;
    while (!controller.signal.aborted && Date.now() < deadline) {
      let status;
      try { status = job.task === "stems" || job.request.parts ? await getStemsJob(job.stackJob) : isSfx(job) ? await getSoundJob(job.stackJob) : await getMusicJob(job.stackJob); }
      catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof StackMusicError && error.status === 404) { fail(job, "lost_job"); return; }
        await sleep(POLL_MS * 2, controller.signal); continue;
      }
      if (controller.signal.aborted || stopped(job)) return;
      if (status.state === "done") {
        if (await finish(job, actor, status.data ?? [], controller.signal) === false) continue;
        return;
      }
      if (status.state === "cancelled" && status.code === "no_memory") {
        const request = job.request as MusicRequest & { memoryRequeues?: number };
        const retries = request.memoryRequeues ?? 0;
        if (requeueAfterCritical({ requeues: retries }) === "requeue_head") { request.memoryRequeues = retries + 1; job.state = "queued"; job.stackJob = null; job.stage = "requeued_memory"; job.progress = 0; saveMusicJob(job); return; }
        fail(job, "no_memory"); return;
      }
      if (status.state === "failed" && status.code === "transcript_unavailable" && job.request.minor && ["text2music", "remake", "variation"].includes(job.task) && !job.request.checkRetried) {
        // MUSIC-GEN-22: a teen's or child's song the Stack's sung-word check heard nothing in is made once more (a fresh seed), with the check still asked for.
        // It is never made unchecked: a second failure ends the song with the plain check line (`fail`).
        const request = job.request as MusicRequest & { stackBody?: Omit<MusicBody, "timeout_ms"> };
        request.checkRetried = true;
        const previous = job.stackJob!;
        const seed = ((job.seed ?? request.seed ?? 0) % 2_147_483_646) + 1;
        request.seed = seed;
        const retryBody = { ...(request.stackBody ?? musicBody(job.request, "text2music")), seed };
        if (request.stackBody) request.stackBody.seed = seed;
        job.stage = "retake"; job.state = "running"; job.progress = 0; job.etaSeconds = null; job.position = null; saveMusicJob(job);
        await cancelOrDeleteMusic(previous);
        if (controller.signal.aborted || stopped(job)) return;
        const submitted = await submitMusic({ ...slotBodyFor(job, await withCheckIfAvailable(retryBody, job)), timeout_ms: 1 });
        if (controller.signal.aborted || stopped(job)) { await cancelOrDeleteMusic(submitted.job); return; }
        job.stackJob = submitted.job; saveMusicJob(job);
        if (submitted.done && await finish(job, actor, submitted.done, controller.signal) !== false) return;
        continue;
      }
      if (status.state === "failed" && status.code === "transcript_unavailable" && job.task === "text2music" && !job.request.unchecked && !job.request.minor) {
        // The Stack's sung-word check heard nothing (a soft or odd vocal). A song the check cannot hear is delivered unchecked, never failed by the check: make it once more without asking for it.
        const request = job.request as MusicRequest & { stackBody?: Omit<MusicBody, "timeout_ms"> };
        request.unchecked = true; if (request.stackBody) delete request.stackBody.transcribe;
        const { transcribe: _noCheck, ...retryBody } = request.stackBody ?? musicBody(job.request, "text2music");
        const submitted = await submitMusic({ ...slotBodyFor(job, retryBody), timeout_ms: 1 });
        if (controller.signal.aborted || stopped(job)) { await cancelOrDeleteMusic(submitted.job); return; }
        job.stackJob = submitted.job; job.stage = "retake"; job.progress = 0; job.etaSeconds = null; job.position = null; saveMusicJob(job);
        if (submitted.done && await finish(job, actor, submitted.done, controller.signal) !== false) return;
        continue;
      }
      if (status.state === "failed") { fail(job, status.code ?? "failed"); return; }
      if (status.state === "cancelled") { refundChildSong(job); job.state = "cancelled"; saveMusicJob(job); return; }
      const before = [job.state, job.stage, job.progress];
      job.state = status.state === "queued" ? "queued" : "running";
      // Stage labels come from a closed map at the card boundary, never from arbitrary Stack text.
      job.stage = job.request.retried && status.state === "queued" ? "longer" : status.stage ?? null; job.progress = Math.max(0, Math.min(0.99, status.progress_fraction ?? 0));
      job.etaSeconds = status.eta_seconds ?? null;
      // A poll that changed nothing visible writes nothing and refreshes no queue; the ETA stays current on the live object. The stop guard still runs.
      if (job.state === before[0] && job.stage === before[1] && job.progress === before[2]) skipUnchangedSave(job); else saveMusicJob(job);
      if (stopped(job)) return; // a stop stored by another writer is adopted by the save or the guard
      await sleep(POLL_MS, controller.signal);
    }
    if (!controller.signal.aborted) fail(job, "timeout");
  } catch (error) { if (!controller.signal.aborted) fail(job, error instanceof StackMusicError ? error.code : "failed"); }
  finally {
    watching.delete(job.id); if (job.state !== "queued") liveJobs.delete(job.id); forgetRemovedMusicJob(job.id);
    if (job.stackJob) {
      if (job.request.voiceSwap || job.request.parts) await deleteStemsJob(job.stackJob);
      else await dropStackJob(job, job.stackJob);
    }
    refreshHouseholdQueue();
  }
}
async function finish(job: MusicJob, actor: PersonRow, songs: StackSong[], signal: AbortSignal): Promise<false | void> {
  if (stopped(job)) return;
  if (job.request.voiceSwap) return finishVoiceSwap(job, actor, songs as unknown as StackStem[], signal);
  if (job.request.parts) return finishParts(job, actor, songs as unknown as StackStem[], signal);
  if (job.task === "stems") return finishStems(job, actor, songs as unknown as StackStem[], signal);
  const firstSong = songs[0];
  if (!firstSong || !Number.isFinite(firstSong.duration_s) || !Number.isFinite(firstSong.seed)) { fail(job, "bad_reply"); return; }
  let song: StackSong = firstSong;
  // MUSIC-GEN-15: the words as sung. A teen's or child's song must have been checked (its lane's floor on the Stack's transcript); an adult's is checked when
  // the Stack returned a transcript. The transcript is read here and dropped: nothing below stores, logs or returns it.
  const lane = songLaneFor(actor, job.request);
  const sung = (transcript: unknown) => musicProtections({ actor, band: lane }).checkSung(transcript, { instrumental: job.request.instrumental === true });
  if (!job.request.retried && ["text2music", "remake", "variation"].includes(job.task) && song.lrc
    && sungLyricsFromLrc(song.lrc, song.duration_s).length < sungLyricsFromLrc(song.lrc, null, { keepSqueezed: true }).length) {
    const ceiling = (await musicEngineStatus())?.limits.max_seconds ?? job.request.max_seconds;
    if (signal.aborted || stopped(job)) return;
    if (ceiling !== undefined && job.request.seconds < ceiling) {
      const previous = job.stackJob!;
      job.request.seconds = Math.min(ceiling, Math.round(job.request.seconds * 1.3));
      job.request.retried = true; job.request.max_seconds = ceiling;
      // The retry goes out as the song was queued: its own task, fields and level, only longer. A requeue after this resubmits the longer length.
      const stored = (job.request as MusicRequest & { stackBody?: Omit<MusicBody, "timeout_ms"> }).stackBody;
      const retryBody = { ...(stored ?? musicBody(job.request, "text2music")), duration_s: job.request.seconds };
      if (stored) stored.duration_s = job.request.seconds;
      job.stage = "longer"; job.state = "running"; job.progress = 0; job.etaSeconds = null; job.position = null;
      saveMusicJob(job);
      await cancelOrDeleteMusic(previous);
      if (signal.aborted || stopped(job)) return;
      const submitted = await submitMusic({ ...slotBodyFor(job, await withCheckIfAvailable(retryBody, job)), timeout_ms: 1 });
      if (signal.aborted || stopped(job)) { await cancelOrDeleteMusic(submitted.job); return; }
      job.stackJob = submitted.job; saveMusicJob(job);
      if (submitted.done) return finish(job, actor, submitted.done, signal);
      return false;
    }
  }
  if (job.task === "text2music" && !job.request.instrumental && !job.request.sound && !!job.request.lyrics?.trim()
    && job.request.lyrics.trim() !== "[Instrumental]" && !job.request.retaken && typeof song.transcript === "string"
    && needsRetake(wordsHeardShare(job.request.lyrics, song.transcript))) {
    if (signal.aborted || stopped(job)) return;
    // The first take stays on the Stack with its score until the second one is judged; the better one is delivered.
    const previous = job.stackJob!;
    const seed = ((job.seed ?? job.request.seed ?? 0) % 2_147_483_646) + 1;
    job.request.retaken = true; job.request.seed = seed;
    // The first take is kept with its check result and without its words (rule 6a): a held first take is never the one kept.
    const { transcript: _firstWords, ...firstWithoutWords } = song;
    job.request.firstTake = { stackJob: previous, heard: wordsHeardShare(job.request.lyrics!, song.transcript), song: firstWithoutWords, sung: (await sung(song.transcript)).ok };
    const stored = (job.request as MusicRequest & { stackBody?: Omit<MusicBody, "timeout_ms"> }).stackBody;
    const retryBody = { ...(stored ?? musicBody(job.request, "text2music")), seed };
    if (stored) stored.seed = seed;
    job.stage = "retake"; job.state = "running"; job.progress = 0; job.etaSeconds = null; job.position = null;
    saveMusicJob(job);
    if (signal.aborted || stopped(job)) return;
    const submitted = await submitMusic({ ...slotBodyFor(job, await withCheckIfAvailable(retryBody, job)), timeout_ms: 1 });
    if (signal.aborted || stopped(job)) { await cancelOrDeleteMusic(submitted.job); return; }
    job.stackJob = submitted.job; saveMusicJob(job);
    if (submitted.done) return finish(job, actor, submitted.done, signal);
    return false;
  }
  const first = job.request.firstTake;
  let checkedAlready = false;
  if (first) {
    const secondHeard = typeof song.transcript === "string" && job.request.lyrics ? wordsHeardShare(job.request.lyrics, song.transcript) : 0;
    const keepFirst = first.sung === true && betterTake({ id: "first", heard: first.heard }, { id: "second", heard: secondHeard }) === "first";
    checkedAlready = keepFirst;
    const loser = keepFirst ? job.stackJob! : first.stackJob;
    if (keepFirst) { job.stackJob = first.stackJob; song = first.song; job.request.seed = first.song.seed; }
    delete job.request.firstTake;
    saveMusicJob(job);
    await cancelOrDeleteMusic(loser);
  }
  if (!checkedAlready && ["text2music", "remake", "variation"].includes(job.task) && !isSfx(job) && !job.request.sound) {
    const verdict = await sung(song.transcript);
    if (!verdict.ok) {
      if (signal.aborted || stopped(job)) return;
      // Withheld, like a withheld picture: the card shows the lane's fixed line, no file is stored, and the Stack's copy is deleted when the watch ends.
      job.state = "failed"; job.errorCode = verdict.reason === "held" ? "words_withheld" : "words_unchecked"; job.errorLine = verdict.line;
      if (lane === "child" && verdict.reason === "held") markKidWithheld(job.id); else refundChildSong(job);
      saveMusicJob(job);
      return;
    }
  }
  const bytes = isSfx(job) ? await fetchSound(job.stackJob!) : await fetchSong(job.stackJob!);
  if (signal.aborted) return;
  if (bytes.length < 12 || Buffer.from(bytes.subarray(4, 8)).toString() !== "ftyp") { fail(job, "bad_file"); return; }
  // The model comes from the Stack's own result, never from a constant: an unknown one is stamped unknown and never cleared.
  let soundBytes = bytes, soundSeconds = song.duration_s;
  const shape = job.request.sound;
  if (shape && (shape.loop || shape.trimTo)) {
    // A short or looping sound is shaped here, never by the model: cut to the asked length, then the tail is crossfaded into the head.
    // A host without an audio tool keeps the plain sound, and the card says it is not trimmed or not seamless.
    const shaped = await shapeSoundM4a(bytes, { trimTo: shape.trimTo, loop: shape.loop });
    if (signal.aborted) return;
    if (shape.loop) shape.looped = !!shaped;
    if (shape.trimTo) shape.trimmed = !!shaped;
    if (shaped) { soundBytes = shaped; soundSeconds = m4aSeconds(shaped) ?? (shape.trimTo ?? song.duration_s); }
  }
  const stamp = modelStampFor(job.request.sound ? "sfx" : job.task, song.model, job.parentFileId ? provenanceFor(job.parentFileId) : null, { revision: song.revision, licence: song.licence });
  const provenance: GenerationProvenance = {
    kind: job.request.sound ? "sound" : "music", job_id: job.id, task: job.request.sound ? "sfx" : job.request.score ? "text2music" : (job.task === "effect" ? "trim" : job.task) as GenerationProvenance["task"], ...stamp, seed: song.seed, duration_s: soundSeconds,
    bpm: song.bpm ?? job.request.bpm ?? null, key: song.key ?? job.request.key ?? null,
    parent_file_id: job.request.ownedFile ? null : job.parentFileId, source_kind: job.request.ownedFile ? "upload" : job.parentFileId ? "made_here" : "none",
    made_at: new Date().toISOString(),
  };
  if (job.temporary) {
    job.fileId = newFileId();
    temporarySongs.set(job.fileId, { bytes: soundBytes, jobId: job.id, personId: job.personId, conversationId: job.conversationId!, createdAt: Date.parse(job.createdAt), provenance });
  } else {
    // A quick edit may finish before the turn is written. Forget aborts this wait and prevents resurrection.
    let turn = false;
    for (let i = 0; i < 120 && !signal.aborted; i++) {
      if (db.select({ id: conversationTurns.id }).from(conversationTurns).where(and(eq(conversationTurns.id, job.turnId!), eq(conversationTurns.personId, actor.id))).get()) { turn = true; break; }
      await sleep(500, signal);
    }
    if (signal.aborted) return;
    if (!turn) { fail(job, "lost_turn"); return; }
    const made = createAttachment(actor, { conversationId: job.conversationId!, turnId: job.turnId!, mediaType: "audio/mp4", bytes: soundBytes, provenance: MUSIC_NOTE + JSON.stringify(provenance), deduplicate: false, retention: "conversation" });
    if (!made.ok) { fail(job, made.status === 403 ? "storage_full" : "save_failed"); return; }
    job.fileId = made.value.id;
  }
  if (song.replay) job.request.replay = song.replay;
  if (job.task === "cover" && !job.request.instrumental && !job.request.sound && job.parentFileId) {
    // RESTYLE-GENRE-AND-TUNE: judge the new sound against the style asked for and the song it came from; the plain line replaces the card note.
    const source = provenanceFor(job.parentFileId);
    const checked = genreCheck({ style: job.request.description, bpm: song.bpm ?? null, key: song.key ?? null, srcBpm: source?.bpm ?? null, srcKey: source?.key ?? null });
    job.request.genreCheck = checked;
    if (!job.request.note || job.request.note.startsWith("Restyled:")) job.request.note = checked.line;
  }
  job.seed = song.seed; job.durationS = soundSeconds; job.lrc = song.lrc ?? null;
  if (stopped(job)) return;
  job.state = "done"; job.stage = "ready"; job.progress = 1; job.etaSeconds = 0; job.errorCode = null; job.errorLine = null;
  saveMusicJob(job);
  if (job.request.sound && !job.temporary && job.fileId && musicJobLockState(job, actor) === "open") {
    const { promoteMadeSoundFile } = await import("@/lib/media/appHost");
    promoteMadeSoundFile(actor, job.fileId);
  }
  if (job.request.sound) void startNextSoundTake(job, actor).catch((error) => stopTakes(job, error));
  else if (job.request.takes) void startNextSongTake(job, actor).catch((error) => stopTakes(job, error));
  if (!job.request.sound) {
    void startSongCover(actor, job).catch((error) => logFollowUp("cover", job, error));
    // MUSIC-GEN-20b: word timing runs in the background and never blocks or fails the song.
    void startWordTiming(job, bytes).catch((error) => logFollowUp("word timing", job, error));
  }
}
/** SOUNDS-FOLLOW-01: a request for up to three takes runs them one after another (a person has one music job at a time); each take is its own job and Library item. A take that fails or is stopped ends the run. */
async function startNextSoundTake(job: MusicJob, actor: PersonRow): Promise<void> {
  const sound = job.request.sound, takes = sound?.takes;
  if (!sound || !takes || takes.index + 1 >= takes.total || !job.conversationId || !job.turnId) return;
  const request: MusicRequest = { description: job.request.description, instrumental: true, lyrics: job.request.lyrics, seconds: job.request.seconds, quality: "quick", max_seconds: job.request.max_seconds,
    sound: { loop: sound.loop, surprise: sound.surprise, ...(sound.engine ? { engine: sound.engine } : {}), ...(sound.trimTo ? { trimTo: sound.trimTo } : {}), takes: { ...takes, index: takes.index + 1 } } };
  const body = musicBody(request, "text2music"); body.quality = "quick";
  await startMusicJob({ actor, conversationId: job.conversationId, turnId: job.turnId, companionId: job.companionId ?? null, temporary: job.temporary, task: "text2music", request, body, parentFileId: null });
}
/** MP-05: the next take of a song request. Same words and sound, the next seed (so each take is a different song and the seed is shown in its details); each take is its own queue job. A take that fails or is stopped ends the run. */
export async function startNextSongTake(job: MusicJob, actor: PersonRow): Promise<void> {
  const takes = job.request.takes;
  if (!takes || job.request.sound || takes.index + 1 >= takes.total || !job.conversationId || !job.turnId) return;
  const { stackBody: _stackBody, ...base } = job.request as MusicRequest & { stackBody?: unknown };
  const request: MusicRequest = { ...base, seed: ((job.seed ?? base.seed ?? 0) % 2_147_483_646) + 1, takes: { ...takes, index: takes.index + 1 } };
  const body = musicBody(request, "text2music"); body.quality = request.quality ?? "quick";
  await startMusicJob({ actor, conversationId: job.conversationId, turnId: job.turnId, companionId: job.companionId ?? null, temporary: job.temporary, task: "text2music", request, body, parentFileId: null });
}
/** SOUNDS-FOLLOW-01: save a finished job that was built outside the Stack (a sound laid into a song). */
export function saveFinishedMusicJob(job: MusicJob): void { saveMusicJob(job); }
async function finishStems(job: MusicJob, actor: PersonRow, stems: StackStem[], signal: AbortSignal): Promise<void> {
  if (!stems.length || stems.some((s) => !["vocals", "drums", "bass", "other"].includes(s.stem) || !s.url)) { fail(job, "bad_reply"); return; }
  let turn = false;
  for (let i = 0; i < 120 && !signal.aborted; i++) {
    if (db.select({ id: conversationTurns.id }).from(conversationTurns).where(and(eq(conversationTurns.id, job.turnId!), eq(conversationTurns.personId, actor.id))).get()) { turn = true; break; }
    await sleep(500, signal);
  }
  if (signal.aborted || stopped(job)) return;
  if (!turn) { fail(job, "lost_turn"); return; }
  const owned = job.request.ownedFile === true;
  const ownedStill = owned && !!job.parentFileId && !!db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.id, job.parentFileId), eq(attachments.ownerPersonId, actor.id), isNull(attachments.deletedAt))).get();
  // A file the person owns has no generation record of its own: its stems carry an unknown model stamp and the "upload" source, so commercial use is never claimed and no edit takes them as a source.
  const parent: GenerationProvenance | null = owned
    ? (ownedStill ? { kind: "music", job_id: job.id, task: "trim" /* the pinned spec has no "stems" task value yet; the model stamp below is unknown and the source is "upload" */, ...modelStampFor("stems", null, null), seed: 0, duration_s: 0, bpm: null, key: null, parent_file_id: job.parentFileId, source_kind: "upload", made_at: new Date().toISOString() } : null)
    : (job.parentFileId ? provenanceFor(job.parentFileId) : null);
  if (!parent) { fail(job, owned ? "lost_job" : "source_not_made_here"); return; }
  const baseTitle = job.request.title ?? "Song"; const batch = job.id;
  // A job that ends early keeps none of its stems: every stem saved so far is removed again, so a failed or stopped split never shows as finished songs.
  const original = job.request;
  const saved: Array<{ target: MusicJob; fileId: string }> = [];
  const discard = (): void => {
    for (const { target, fileId } of saved) {
      try {
        if (job.temporary) temporarySongs.delete(fileId);
        else { const row = db.select().from(attachments).where(eq(attachments.id, fileId)).get(); if (row) { const path = purgeFileRecord(row); if (path) removeFileBlobs([path]); } }
        if (target.id !== job.id) { if (!job.temporary) db.delete(musicJobs).where(eq(musicJobs.id, target.id)).run(); memory.delete(target.id); }
      } catch (error) { logFollowUp("stem cleanup", job, error); }
    }
    if (saved.some((entry) => entry.target.id === job.id)) {
      job.fileId = null; job.request = original; job.durationS = null; job.seed = null;
      // Written directly: a stopped job's stored stop must stay, and only the saved stem is taken off the row.
      if (!job.temporary) { try { db.update(musicJobs).set({ fileId: null, request: JSON.stringify(original), durationS: null, seed: null }).where(eq(musicJobs.id, job.id)).run(); } catch (error) { logFollowUp("stem cleanup", job, error); } }
    }
    saved.length = 0;
  };
  try {
    for (let i = 0; i < stems.length; i++) {
      const stem = stems[i]!; const bytes = await fetchStem(stem.url);
      if (signal.aborted || stopped(job)) { discard(); return; }
      if (bytes.length < 12 || Buffer.from(bytes.subarray(4, 8)).toString() !== "ftyp") { discard(); fail(job, "bad_file"); return; }
      const target = i === 0 ? job : { ...job, id: newMusicJobId(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), fileId: null, stackJob: null };
      const seconds = owned ? Math.round(m4aSeconds(bytes) ?? job.request.seconds) : job.request.seconds;
      const provenance: GenerationProvenance = { ...parent, job_id: target.id, duration_s: seconds, parent_file_id: job.parentFileId, source_kind: owned ? "upload" : "made_here", made_at: new Date().toISOString() };
      let fileId: string;
      if (job.temporary) {
        fileId = newFileId(); temporarySongs.set(fileId, { bytes, jobId: target.id, personId: job.personId, conversationId: job.conversationId!, createdAt: Date.parse(target.createdAt), provenance });
      } else {
        const made = createAttachment(actor, { conversationId: job.conversationId!, turnId: job.turnId!, mediaType: "audio/mp4", bytes, provenance: MUSIC_NOTE + JSON.stringify(provenance), deduplicate: false, retention: "conversation" });
        if (!made.ok) { discard(); fail(job, made.status === 403 ? "storage_full" : "save_failed"); return; }
        fileId = made.value.id;
      }
      target.fileId = fileId; saved.push({ target, fileId });
      // A copy never carries the queued Stack body (it would be stored once per stem for nothing).
      const { stackBody: _stackBody, ...rest } = job.request as MusicRequest & { stackBody?: unknown };
      target.request = { ...rest, title: `${baseTitle} (${stem.stem})`, stemsOf: batch, instrumental: stem.stem !== "vocals", seconds };
      target.seed = parent.seed ?? job.seed ?? 0; target.durationS = seconds;
      // The job itself turns done only after its last stem, so a stop between stems still stops it.
      if (i > 0) { target.state = "done"; target.stage = "ready"; target.progress = 1; target.etaSeconds = 0; target.errorCode = null; target.errorLine = null; }
      persistMusicJob(target);
      if (signal.aborted || stopped(job)) { discard(); return; }
    }
  } catch (error) { discard(); throw error; }
  delete (job.request as { stackBody?: unknown }).stackBody;
  job.state = "done"; job.stage = "ready"; job.progress = 1; job.etaSeconds = 0; job.errorCode = null; job.errorLine = null;
  saveMusicJob(job);
}
async function finishParts(job: MusicJob, actor: PersonRow, stems: StackStem[], signal: AbortSignal): Promise<void> {
  const kept = job.request.parts;
  if (!kept || !stems.length || stems.some((s) => !["vocals", "drums", "bass", "other"].includes(s.stem) || !s.url)) { fail(job, "bad_reply"); return; }
  let turn = false;
  for (let i = 0; i < 120 && !signal.aborted; i++) {
    if (db.select({ id: conversationTurns.id }).from(conversationTurns).where(and(eq(conversationTurns.id, job.turnId!), eq(conversationTurns.personId, actor.id))).get()) { turn = true; break; }
    await sleep(500, signal);
  }
  if (signal.aborted || stopped(job)) return;
  if (!turn) { fail(job, "lost_turn"); return; }
  try {
    const fetched: Partial<Record<"vocals" | "drums" | "bass" | "other", Uint8Array>> = {};
    for (const stem of stems) if (kept.keep.includes(stem.stem)) fetched[stem.stem] = await fetchStem(stem.url);
    if (signal.aborted || stopped(job)) return;
    const bytes = await mixMusicParts(fetched, kept.keep);
    if (signal.aborted || stopped(job)) return;
    if (bytes.length < 12 || Buffer.from(bytes.subarray(4, 8)).toString() !== "ftyp") { fail(job, "bad_file"); return; }
    const owned = job.request.ownedFile === true;
    const parent = owned ? null : job.parentFileId ? provenanceFor(job.parentFileId) : null;
    if (!owned && !parent) { fail(job, "source_not_made_here"); return; }
    const seconds = Math.round(m4aSeconds(bytes) ?? job.request.seconds);
    const provenance: GenerationProvenance = { kind: "music", job_id: job.id, task: "trim", ...modelStampFor("trim", null, parent), seed: null, duration_s: seconds,
      bpm: parent?.bpm ?? null, key: parent?.key ?? null, parent_file_id: job.parentFileId, source_kind: owned ? "upload" : "made_here", made_at: new Date().toISOString() };
    if (job.temporary) {
      job.fileId = newFileId(); temporarySongs.set(job.fileId, { bytes, jobId: job.id, personId: job.personId, conversationId: job.conversationId!, createdAt: Date.parse(job.createdAt), provenance });
    } else {
      const made = createAttachment(actor, { conversationId: job.conversationId!, turnId: job.turnId!, mediaType: "audio/mp4", bytes, provenance: MUSIC_NOTE + JSON.stringify(provenance), deduplicate: false, retention: "conversation" });
      if (!made.ok) { fail(job, made.status === 403 ? "storage_full" : "save_failed"); return; }
      job.fileId = made.value.id;
    }
    delete (job.request as { stackBody?: unknown }).stackBody;
    job.request = { ...job.request, title: job.request.title ?? "Song", instrumental: kept.keep.length === 1 && kept.keep[0] !== "vocals", seconds };
    job.durationS = seconds; job.seed = parent?.seed ?? null; job.state = "done"; job.stage = "ready"; job.progress = 1; job.etaSeconds = 0; job.errorCode = null; job.errorLine = null;
    saveMusicJob(job);
  } catch (error) { fail(job, error instanceof StackMusicError ? error.code : "stems_failed"); }
}
/** One job owns all private split and converted audio. Only the final mix is saved as a song. */
async function finishVoiceSwap(job: MusicJob, actor: PersonRow, stems: StackStem[], signal: AbortSignal): Promise<void> {
  const target = job.request.voiceSwap;
  if (!target || !stems.length || stems.some((s) => !["vocals", "drums", "bass", "other"].includes(s.stem) || !s.url)) { fail(job, "voice_swap"); return; }
  let turn = false;
  for (let i = 0; i < 120 && !signal.aborted; i++) {
    if (db.select({ id: conversationTurns.id }).from(conversationTurns).where(and(eq(conversationTurns.id, job.turnId!), eq(conversationTurns.personId, actor.id))).get()) { turn = true; break; }
    await sleep(500, signal);
  }
  if (signal.aborted || stopped(job)) return;
  if (!turn) { fail(job, "voice_swap"); return; }
  try {
    const reference = readClonedVoiceClip(target.voiceId);
    if (!reference) { fail(job, "voice_swap"); return; }
    const fetched: Partial<Record<"vocals" | "drums" | "bass" | "other", Uint8Array>> = {};
    for (const stem of stems) fetched[stem.stem] = await fetchStem(stem.url);
    const vocals = fetched.vocals;
    if (!vocals || !fetched.drums || !fetched.bass || !fetched.other || signal.aborted || stopped(job)) { if (!signal.aborted) fail(job, "voice_swap"); return; }
    job.stage = "voice-convert"; job.progress = 0.45; job.etaSeconds = null; saveMusicJob(job);
    const submitted = await submitVoiceConvert(Buffer.from(vocals).toString("base64"), Buffer.from(reference.bytes).toString("base64"));
    let convertedBytes: Uint8Array;
    try {
      let converted = submitted.done;
      const deadline = Date.now() + 20 * 60_000;
      while (!converted && Date.now() < deadline && !signal.aborted && !stopped(job)) {
        await sleep(POLL_MS, signal);
        const status = await getVoiceConvertJob(submitted.job);
        if (status.state === "done") converted = status.data ?? null;
        else if (status.state === "failed" || status.state === "cancelled") throw new StackMusicError(500, "voice_swap");
        else { job.stage = status.stage ?? "voice-convert"; job.progress = Math.max(0.45, Math.min(0.85, 0.45 + 0.4 * (status.progress_fraction ?? 0))); job.etaSeconds = status.eta_seconds ?? null; saveMusicJob(job); }
      }
      if (signal.aborted || stopped(job)) return;
      if (!converted) throw new StackMusicError(504, "voice_swap");
      convertedBytes = await fetchConverted(converted.url);
    } finally { await deleteVoiceConvertJob(submitted.job); }
    if (signal.aborted || stopped(job)) return;
    job.stage = "mix"; job.progress = 0.88; job.etaSeconds = null; saveMusicJob(job);
    const mixed = await mixMusicParts({ drums: fetched.drums, bass: fetched.bass, other: fetched.other, converted_vocals: convertedBytes }, ["drums", "bass", "other", "converted_vocals"]);
    if (signal.aborted || stopped(job)) return;
    if (mixed.length < 12 || Buffer.from(mixed.subarray(4, 8)).toString() !== "ftyp") { fail(job, "voice_swap"); return; }
    const owned = job.request.ownedFile === true;
    const parent = owned ? null : job.parentFileId ? provenanceFor(job.parentFileId) : null;
    if (!owned && !parent) { fail(job, "voice_swap"); return; }
    const seconds = Math.round(m4aSeconds(mixed) ?? job.request.seconds);
    const provenance: GenerationProvenance = { kind: "music", job_id: job.id, task: "cover",
      model: { id: "unknown", revision: "unknown", licence: "unknown" }, engine: { id: "unknown", version: "unknown" },
      commercial_use: "unknown", commercial_basis: "The voice conversion model is unknown, so its licence and training data are not cleared for commercial use.", seed: null,
      duration_s: seconds, bpm: parent?.bpm ?? null, key: parent?.key ?? null, parent_file_id: job.parentFileId,
      source_kind: owned ? "upload" : "made_here", made_at: new Date().toISOString() };
    if (job.temporary) {
      job.fileId = newFileId(); temporarySongs.set(job.fileId, { bytes: mixed, jobId: job.id, personId: job.personId, conversationId: job.conversationId!, createdAt: Date.parse(job.createdAt), provenance });
    } else {
      const made = createAttachment(actor, { conversationId: job.conversationId!, turnId: job.turnId!, mediaType: "audio/mp4", bytes: mixed, provenance: MUSIC_NOTE + JSON.stringify(provenance), deduplicate: false, retention: "conversation" });
      if (!made.ok) { fail(job, made.status === 403 ? "storage_full" : "voice_swap"); return; }
      job.fileId = made.value.id;
    }
    job.request = { ...job.request, title: job.request.title ?? "Song", instrumental: false, seconds };
    job.durationS = seconds; job.seed = null; job.state = "done"; job.stage = "ready"; job.progress = 1; job.etaSeconds = 0; job.errorCode = null; job.errorLine = null; saveMusicJob(job);
  } catch { if (!signal.aborted) fail(job, "voice_swap"); }
}
export async function cancelMusicJob(actor: PersonRow, id: string): Promise<MusicJob | null> {
  const job = getMusicJobFor(actor, id);
  if (!job || !["queued", "running"].includes(job.state)) return job;
  // Drop it from the live set first: a submit still in flight sees the stop when it returns and frees the Stack's copy.
  watching.get(job.id)?.abort(); liveJobs.delete(job.id);
  refundChildSong(job); job.state = "cancelled"; job.errorCode = null; job.errorLine = null; saveMusicJob(job);
  if (job.stackJob) await dropStackJob(job, job.stackJob);
  return job;
}
export function resumeMusicJobs(): void {
  for (const job of pendingMusicJobs()) {
    const person = db.select().from(people).where(eq(people.id, job.personId)).get();
    if (!person) { fail(job, "lost_job"); continue; }
    // MP-02: an effect runs inside this process; after a restart it cannot be picked up, so it ends with a line that says to ask again.
    if (job.request.effect) { job.state = "failed"; job.errorCode = "effect_failed"; job.errorLine = "The change was interrupted. Ask for it again."; saveMusicJob(job); continue; }
    if (job.request.speech) { void resumeSpeechJob(job); continue; }
    if (job.request.score) { void resumeScoreJob(job); continue; }
    liveJobs.set(job.id, job);
    if (job.stackJob) void watch(job, person);
  }
  void releaseHouseholdQueue();
}
export function readMusicFile(actor: PersonRow, job: MusicJob, fileId: string): { bytes: Uint8Array; mediaType: string; sha256: string } | null {
  if (musicJobLockState(job, actor) !== "open") return null;
  if (job.id.startsWith("upload-")) { // the synthetic source of resolveSongSource; finished jobs (stems, edits of an upload) read through the made-song path below
    if (job.personId !== actor.id || job.fileId !== fileId) return null;
    const owned = readOwnedAudioBytes(actor, fileId);
    return owned.ok ? { bytes: owned.bytes, mediaType: owned.row.mediaType, sha256: owned.sha256 } : null;
  }
  if (job.personId !== actor.id || job.fileId !== fileId || !job.conversationId) return null;
  if (job.temporary) {
    pruneMusicJobs(); const song = temporarySongs.get(fileId);
    if (!song || song.personId !== actor.id || song.conversationId !== job.conversationId) return null;
    return { bytes: song.bytes, mediaType: "audio/mp4", sha256: createHash("sha256").update(song.bytes).digest("hex") };
  }
  const row = db.select().from(attachments).where(and(eq(attachments.id, fileId), eq(attachments.ownerPersonId, actor.id), eq(attachments.conversationId, job.conversationId))).get();
  if (!row || row.mediaType !== "audio/mp4" || !generationOf(row.provenance)) return null;
  const read = readAttachmentForConversation(actor, job.conversationId, fileId);
  return read.ok ? { bytes: read.value.bytes, mediaType: "audio/mp4", sha256: row.sha256 } : null;
}
export interface MusicFileHandle { size: number; mediaType: string; read(start: number, endExclusive: number): Uint8Array }
const verifiedFiles = new Map<string, { size: number; mtimeMs: number }>();
/**
 * The song's bytes for the file routes. The integrity hash runs once per file (and again only when the file's size or
 * modified time changes); Range slices are then read straight from the file, so seeking never re-reads and re-hashes
 * the whole song. Ownership is checked on every call.
 */
export function openMusicFile(actor: PersonRow, job: MusicJob, fileId: string): MusicFileHandle | null {
  if (musicJobLockState(job, actor) !== "open") return null;
  if (job.personId !== actor.id || job.fileId !== fileId || !job.conversationId) return null;
  if (job.temporary) {
    pruneMusicJobs(); const song = temporarySongs.get(fileId);
    if (!song || song.personId !== actor.id || song.conversationId !== job.conversationId) return null;
    return { size: song.bytes.length, mediaType: "audio/mp4", read: (start, end) => song.bytes.subarray(start, end) };
  }
  const row = db.select().from(attachments).where(and(eq(attachments.id, fileId), eq(attachments.ownerPersonId, actor.id), eq(attachments.conversationId, job.conversationId))).get();
  if (!row || row.mediaType !== "audio/mp4" || !generationOf(row.provenance)) return null;
  const path = attachmentFilePath(row.storagePath);
  let stat; try { stat = statSync(path); } catch { verifiedFiles.delete(fileId); return null; }
  const seen = verifiedFiles.get(fileId);
  if (!seen || seen.size !== stat.size || seen.mtimeMs !== stat.mtimeMs || stat.size !== row.size) {
    verifiedFiles.delete(fileId);
    if (!readAttachmentForConversation(actor, job.conversationId, fileId).ok) return null;
    if (verifiedFiles.size >= 200) verifiedFiles.delete(verifiedFiles.keys().next().value!);
    verifiedFiles.set(fileId, { size: stat.size, mtimeMs: stat.mtimeMs });
  }
  return { size: stat.size, mediaType: "audio/mp4", read: (start, end) => {
    const fd = openSync(path, "r");
    try { const size = fstatSync(fd).size; const out = Buffer.alloc(Math.max(0, Math.min(end, size) - start)); readSync(fd, out, 0, out.length, start); return new Uint8Array(out); }
    finally { closeSync(fd); }
  } };
}
/** Metadata only: the tool offer and card polling never load audio bytes or inspect wording. */
function ownsMusicAttachment(actor: PersonRow, job: MusicJob): boolean {
  if (job.personId !== actor.id || !job.fileId || !job.conversationId) return false;
  if (job.temporary) {
    const song = temporarySongs.get(job.fileId);
    return !!song && song.personId === actor.id && song.conversationId === job.conversationId;
  }
  const row = db.select({ provenance: attachments.provenance, mediaType: attachments.mediaType }).from(attachments)
    .where(and(eq(attachments.id, job.fileId), eq(attachments.ownerPersonId, actor.id), eq(attachments.conversationId, job.conversationId), isNull(attachments.deletedAt))).get();
  return row?.mediaType === "audio/mp4" && generationOf(row.provenance) !== null;
}
export function sourceMusicJob(actor: PersonRow, conversationId: string, track: string, temporary: boolean): MusicJob | null {
  const songs = jobsForConversation(actor, conversationId, temporary).filter((j) => j.state === "done" && j.fileId && !j.request.score);
  if (track !== "latest") return songs.find((j) => j.fileId === track && ownsMusicAttachment(actor, j)) ?? null;
  return songs.sort((a, b) => (b.chosenAt ?? b.createdAt).localeCompare(a.chosenAt ?? a.createdAt) || b.id.localeCompare(a.id)).find((j) => ownsMusicAttachment(actor, j)) ?? null;
}
export function conversationHasMusic(actor: PersonRow, conversationId: string, temporary: boolean): boolean { return sourceMusicJob(actor, conversationId, "latest", temporary) !== null; }
/** The song list's card preview: the jobs of every card's conversation and the ownership of every file, read once instead of once per card. */
export type MusicCardPreload = { jobs: (conversationId: string, temporary: boolean) => MusicJob[]; owns: (job: MusicJob) => boolean };
export function preloadMusicCards(actor: PersonRow, roots: MusicJob[]): MusicCardPreload {
  const byConversation = new Map<string, MusicJob[]>();
  const load = (temporary: boolean) => {
    const ids = [...new Set(roots.filter((r) => r.temporary === temporary && r.conversationId).map((r) => r.conversationId!))];
    for (const [id, list] of jobsForConversations(actor, ids, temporary)) byConversation.set(`${temporary ? "t" : "p"}:${id}`, list);
  };
  load(false);
  if (roots.some((r) => r.temporary)) load(true);
  const jobs = (conversationId: string, temporary: boolean): MusicJob[] => byConversation.get(`${temporary ? "t" : "p"}:${conversationId}`) ?? [];
  const fileIds = new Set<string>();
  for (const r of roots) if (r.fileId) fileIds.add(r.fileId);
  for (const list of byConversation.values()) for (const j of list) if (j.fileId) fileIds.add(j.fileId);
  const qualified = new Set<string>();
  const ids = [...fileIds];
  for (let i = 0; i < ids.length; i += 500) {
    const rows = db.select({ id: attachments.id, provenance: attachments.provenance, mediaType: attachments.mediaType, conversationId: attachments.conversationId }).from(attachments)
      .where(and(inArray(attachments.id, ids.slice(i, i + 500)), eq(attachments.ownerPersonId, actor.id), isNull(attachments.deletedAt))).all();
    for (const row of rows) if (row.mediaType === "audio/mp4" && generationOf(row.provenance) !== null && row.conversationId) qualified.add(`${row.id}:${row.conversationId}`);
  }
  const owns = (job: MusicJob): boolean => {
    if (job.personId !== actor.id || !job.fileId || !job.conversationId) return false;
    if (job.temporary) return ownsMusicAttachment(actor, job);
    return qualified.has(`${job.fileId}:${job.conversationId}`);
  };
  return { jobs, owns };
}
/** The connected version tree, scoped to the owner and this conversation. */
export function musicVersions(actor: PersonRow, root: MusicJob, pre?: MusicCardPreload): MusicJob[] {
  if (root.personId !== actor.id || !root.conversationId) return [];
  const owns = (job: MusicJob) => pre ? pre.owns(job) : ownsMusicAttachment(actor, job);
  // A stem is its own track, never a version of the song it was split from: it stays out of the song's family and has none of its own.
  if (root.task === "stems") return root.fileId && owns(root) ? [root] : [];
  const songs = (pre ? pre.jobs(root.conversationId, root.temporary) : jobsForConversation(actor, root.conversationId, root.temporary)).filter((j) => j.fileId && j.task !== "stems" && !j.request.score && owns(j));
  const ids = new Set([root.fileId, root.parentFileId].filter((id): id is string => !!id));
  // MP-05: the takes of one request are versions of one card, so the card's version stepper switches between them.
  const group = root.request.takes?.group;
  if (group) for (const j of songs) if (j.request.takes?.group === group && j.fileId) ids.add(j.fileId);
  let changed = true;
  while (changed) {
    changed = false;
    for (const j of songs) if ((j.fileId && ids.has(j.fileId)) || (j.parentFileId && ids.has(j.parentFileId))) {
      for (const id of [j.fileId, j.parentFileId]) if (id && !ids.has(id)) { ids.add(id); changed = true; }
    }
  }
  return songs.filter((j) => ids.has(j.fileId!)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
/** Rename a song (PAR8a): the title on the root and on every version of it, no new version. Stems keep their own "(Vocals)" suffix. */
export function renameMusicSong(actor: PersonRow, root: MusicJob, title: string): void {
  const clean = title.trim();
  const jobs = new Map<string, MusicJob>([[root.id, root]]);
  for (const version of musicVersions(actor, root)) jobs.set(version.id, version);
  for (const job of jobs.values()) { job.request.title = clean; saveMusicJob(job); }
}
export function useMusicVersion(actor: PersonRow, root: MusicJob, fileId: string): MusicJob | null {
  const selected = musicVersions(actor, root).find((j) => j.fileId === fileId);
  if (!selected) return null;
  const newest = Math.max(Date.now(), ...musicVersions(actor, root).map((j) => Date.parse(j.chosenAt ?? j.createdAt)));
  selected.chosenAt = new Date(newest + 1).toISOString(); saveMusicJob(selected); return selected;
}
registerTemporaryMedia({
  removeConversation: dropTemporaryMusicConversation,
  removePerson: (id) => { for (const job of [...memory.values(), ...liveJobs.values()]) if (job.temporary && job.personId === id) dropMusicJob(job); },
  prune: (ids) => { pruneMusicJobs(); for (const job of [...memory.values(), ...liveJobs.values()]) if (job.temporary && (!job.conversationId || !ids.has(job.conversationId))) dropMusicJob(job); },
});
