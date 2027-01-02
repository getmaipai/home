import { serveBytes } from "@/lib/media/serve";
import { musicPeaksRoutes } from "./musicPeaks";
import { getPictureJob } from "@/lib/pictures/jobs";
import { PERSISTED_HOLDS, answerableFitAsk, pendingFitAsk, type PersistedHold } from "@/lib/jobs/householdQueue";
import { pictureEngineReady } from "@/lib/pictures/ready";
import { pictureDenial } from "@/lib/pictures/policy";
import { startSongCover } from "@/lib/music/cover";
import { maybeBackfillCovers } from "@/lib/music/coverBackfill";
import { EFFECT_CHANGES, EFFECT_LABELS, EFFECT_UNAVAILABLE_LINE, EQ_PRESETS, checkEffect, isEffectChange, startMusicEffectJob } from "@/lib/music/effects";
import { musicAudioTools } from "@/lib/music/mixParts";
import { EXPORT_FAILED_LINE, EXPORT_FORMATS, EXPORT_MEDIA_TYPE, EXPORT_UNAVAILABLE_LINE, convertSong } from "@/lib/music/exportFormat";
import { listVersions } from "@/lib/imageEdit";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { attachments, musicJobs } from "@/db/schema";
import { trashFile } from "@/lib/libraryTrash";
import { dropMusicJob, memory, pruneMusicJobs } from "@/lib/music/store";
// MUSIC-GEN-03: private chat cards and exports, every entrance behind the same age and surface gate.
import { createRoute, z } from "@hono/zod-openapi";
import { createMiddleware } from "hono/factory";
import { bodyLimit } from "hono/body-limit";
import { apiRouter, errorResponses, refuseWith } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { speakerAgeBand } from "@/lib/ageBand";
import type { PersonRow } from "@/types";
import type { AppEnv } from "@/types";
import { musicAdultViewDenial, musicDenial, musicViewDenial, MUSIC_DENIAL_LINE } from "@/lib/music/policy";
import { jobQueueCopy } from "@/lib/jobQueueCopy";
import { laneOf } from "@/lib/pictures/lane";
import { soundEngineStatus, soundStatusReady, musicEngineStatus, musicStatusReady, musicMaxOffered, musicMaxInstalled, musicQualityFor, musicTierOf, MUSIC_MAX_NOT_INSTALLED_LINE } from "@/lib/music/ready";
import { cancelMusicJob, getMusicJobFor, jobsForConversation, jobsForPerson, musicVersions, openMusicFile, plainMusicFailure, preloadMusicCards, prepareOwnedStemsJob, prepareStemsJob, readMusicFile, resolveSongSource, soundWording, startMusicJob, renameMusicSong, useMusicVersion, type MusicCardPreload, type MusicFileHandle, type MusicJob, type QueuedMusicBody } from "@/lib/music/jobs";
import { authorizeTier, maxOffered } from "@/lib/tiers";
import { REFUSED_PREFIX, generateMusicArgs, lengthOf, musicRefusalFor, prepareOwnedMusicEdit, runGenerateMusic, sizeSong, songSecondsFor, startOwnedMusicPartsJob, type MusicToolInput } from "@/lib/music/tool";
import { resolveSound } from "@/lib/music/sound";
import { refuseMusicPrompt, MUSIC_REFUSAL_LINE, householdSongLength } from "@/lib/music/policy";
import { runSongEdit } from "@/lib/music/songEdit";
import { StackMusicError } from "@/lib/music/stack";
import { logTurn, resolveOrCreateConversation } from "@/lib/conversationHistory";
import { newConversationTurnId } from "@/lib/id";
import { sungLyricsFromLrc, withoutLastLines } from "@/lib/music/sections";
import type { MusicRequest, SongLength } from "@/lib/music/types";
import { timedLyricsFor } from "@/lib/music/timedWords";
import { storedLyricsFor, storedTimedLinesFor, ensureStoredWords, NO_WORDS_NOTE } from "@/lib/music/restyleLyrics";
import { requestRealign } from "@/lib/music/libraryAlign";
import { cachedMadePronunciation, cachedMadeTranslation, fillMadePronunciation, fillMadeTranslation, linesNeedingPronunciation, translationLanguage, withTranslation } from "@/lib/music/lyricsTranslate";
import { commercialUseOf, COMMERCIAL_REFUSAL_LINE } from "@/lib/music/commercial";
import { refusePrompt } from "@/lib/pictures/policy";
import { consumeDjLine, deleteCachedDjLine, ensureDjLines, type DjPosition } from "@/lib/music/djLines";
import { youtubeMusicStationHeader, youtubeMusicStationPreview } from "@/lib/media/youtubeMusic";
import { getPersonSettingValue } from "@/lib/settings";
import { readClonedVoiceClip } from "@/lib/clonedVoices";
import { promoteMadeMusicFile, promoteMadeSoundFile, savedMadeSounds } from "@/lib/media/appHost";
import { onSharedScreen } from "@/lib/media/webWatch";
import { runMakeSound, makeSoundArgs } from "@/lib/music/soundMaker";
import { startSpeechJob } from "@/lib/speechJobs";
import { startScoreJob } from "@/lib/scoreJobs";
import { scoreEngineReady } from "@/lib/music/scoreStack";
import { addSoundToSong, soundTakesOf } from "@/lib/music/soundTakes";
import { musicJobLockState, lockedMusicTile, LOCKED_MUSIC_START_LINE } from "@/lib/music/lock";
import { applyWrittenSong, writeSong } from "@/lib/music/lyricsWriter";
import { mediaBandOf } from "@/lib/media/band";
import { MAX_CLIP_BYTES, MAX_CLIP_SECONDS, deviceGate, identifySong, type IdentifyOutcome } from "@/lib/music/identify";
import { recordIdentifyOutcome } from "@/lib/music/identifyLast";
import { resolveListen } from "@/lib/music/listenRequests";
import { takeDialogueClip } from "@/lib/music/dialogueClips";
import { addHeardCandidates, noteHeardSong } from "@/lib/music/heardSong";
import { reportNowPlaying } from "@/lib/music/nowPlaying";
export const musicRoutes = apiRouter();
export function musicRouteAudience(actor: PersonRow) { return { actor, band: speakerAgeBand(actor, new Date()), surface: "chat" as const, surfaceClass: "written" as const, spoken: false }; }
// Making a song needs the full gate (age, surface and the household switch). A person's own existing song (the card, Stop,
// play, download, Use this version) needs only the age and surface lines: switching music off never strands a finished song.
const gate = createMiddleware<AppEnv>(async (c, next) => {
  const denial = musicDenial(musicRouteAudience(c.get("person")));
  if (denial) return c.json({ error: MUSIC_DENIAL_LINE[denial], code: denial }, 403);
  await next();
});
const viewGate = createMiddleware<AppEnv>(async (c, next) => {
  const denial = musicAdultViewDenial(musicRouteAudience(c.get("person")));
  if (denial) return c.json({ error: MUSIC_DENIAL_LINE[denial], code: denial }, 403);
  await next();
});
// CONTENT-POLICY-04: the Make a song route is the one Create door a teen or child may use, for one new song only (the picture lane's switches; the tool's own
// chokepoint rewrites a child's words and refuses everything else). Every other route below keeps the adult-only `gate`.
const newSongGate = createMiddleware<AppEnv>(async (c, next) => {
  const denial = musicDenial(musicRouteAudience(c.get("person")), { newSong: true });
  if (denial) return c.json({ error: MUSIC_DENIAL_LINE[denial], code: denial }, 403);
  await next();
});
const middleware = [requireAuth, gate] as [typeof requireAuth, typeof gate];
const newSongMiddleware = [requireAuth, newSongGate] as [typeof requireAuth, typeof newSongGate];
const viewMiddleware = [requireAuth, viewGate] as [typeof requireAuth, typeof viewGate];
// CONTENT-POLICY-04: the four doors that show a teen's or child's own finished song (the list, the card, stop, and the audio). They follow the picture lane's
// switches; the songs a minor can reach through them are only the ones the lane made (`getMusicJobFor` and the list below). Every other view door stays adult only.
const ownSongViewGate = createMiddleware<AppEnv>(async (c, next) => {
  const denial = musicViewDenial(musicRouteAudience(c.get("person")));
  if (denial) return c.json({ error: MUSIC_DENIAL_LINE[denial], code: denial }, 403);
  await next();
});
const ownSongViewMiddleware = [requireAuth, ownSongViewGate] as [typeof requireAuth, typeof ownSongViewGate];

const nowPlayingRoute = createRoute({ method: "post", path: "/now-playing", tags: ["Music"], summary: "Report the Home music player's current track", middleware: [requireAuth], request: { body: { content: { "application/json": { schema: z.object({ state: z.enum(["playing", "stopped"]), song_id: z.string().max(80).optional(), key: z.string().max(120).optional(), title: z.string().max(120).optional(), artist: z.string().max(120).optional(), album: z.string().max(120).optional(), year: z.number().int().min(1000).max(2999).optional() }) } } } }, responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true), pushed: z.number().int() }) } }, description: "Current player state accepted." }, ...errorResponses({ 400: "Bad body", 401: "Not signed in" }) } });
musicRoutes.openapi(nowPlayingRoute, (c) => {
  try { return c.json(reportNowPlaying(c.get("person"), c.req.valid("json")), 200); }
  catch { return c.json({ ok: true as const, pushed: 0 }, 200); }
});
const refusals = errorResponses({ 401: "Not signed in", 403: "Not available", 404: "No such song", 409: "Commercial export not allowed" });

const djPosition = z.enum(["intro", "transition", "outro"]);
const djPrepareRoute = createRoute({ method: "post", path: "/dj/prepare", tags: ["Music"], summary: "Prepare short DJ lines for upcoming tracks", middleware: viewMiddleware, request: { body: { content: { "application/json": { schema: z.object({ after: z.string().min(1).max(80), next: z.array(z.string().min(1).max(80)).max(2), station: z.string().trim().max(120).optional(), station_id: z.string().max(80).optional(), mode: z.enum(["off", "minimal", "full"]).optional() }) } } } }, responses: { 202: { description: "Preparation queued." }, 204: { description: "DJ is off." }, ...refusals } });
musicRoutes.openapi(djPrepareRoute, async (c) => {
  const actor = c.get("person"), body = c.req.valid("json"); if (onSharedScreen(c.get("deviceId"))) return c.body(null, 204);
  const station = body.station_id ? youtubeMusicStationHeader(actor, c.get("deviceId"), body.station_id) : null; if (body.station_id && !station) return c.body(null, 404);
  const first = station && Array.isArray(station.tuning) && station.tuning.length ? (await youtubeMusicStationPreview(actor, c.get("deviceId"), body.station_id!))[0] : undefined;
  const mode = station ? station.dj : getPersonSettingValue(actor, "music.dj");
  if (mode !== "minimal" && mode !== "full") return c.body(null, 204);
  const prepared = ensureDjLines(actor, body.after, body.next, { stationName: station?.title ?? body.station ?? null, mode, ...(station?.tuning?.length ? { tuning: station.tuning, ...(first ? { tuningTrack: { title: first.title, artist: first.artist } } : {}) } : {}) })
    .catch((error) => console.warn(`[music] DJ lines failed for person ${actor.id}: ${error instanceof StackMusicError ? error.code : "failed"}`));
  // Only a station's opening waits, so its tuning line is ready before the first song.
  if (station?.tuning?.length) await prepared;
  return c.body(null, 202);
});
const djLineRoute = createRoute({ method: "get", path: "/dj/line", tags: ["Music"], summary: "Fetch and consume a prepared DJ line", middleware: viewMiddleware, request: { query: z.object({ before: z.string().min(1).max(80), position: djPosition }) }, responses: { 200: { description: "One audio line." }, 204: { description: "No prepared line." }, ...refusals } });
musicRoutes.openapi(djLineRoute, async (c) => {
  const actor = c.get("person"), query = c.req.valid("query");
  const line = consumeDjLine(actor, query.before, query.position as DjPosition);
  if (!line) return c.body(null, 204);
  return new Response(line.bytes, { headers: { "content-type": line.mediaType, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
});
const djDeleteRoute = createRoute({ method: "delete", path: "/dj/line", tags: ["Music"], summary: "Delete a prepared DJ line", middleware: viewMiddleware, request: { query: z.object({ before: z.string().min(1).max(80), position: djPosition }) }, responses: { 204: { description: "Line deleted or absent." }, ...refusals } });
musicRoutes.openapi(djDeleteRoute, (c) => { const actor = c.get("person"), query = c.req.valid("query"); deleteCachedDjLine(actor, query.before, query.position as DjPosition); return c.body(null, 204); });
const params = z.object({ id: z.string().min(1).max(80) });
const versionSchema = z.object({ id: z.string(), label: z.string(), url: z.string(), has_file: z.boolean().optional(), media_type: z.string().optional(), seed: z.number().nullable().describe("The seed this version was made with.") });
const lockedCardSchema = z.object({ locked: z.literal(true), making: z.boolean() });
const stages = ["Queued", "Loading", "Planning", "Making", "Mixing", "Finishing"] as const;
const soundStages = ["Queued", "Loading", "Making", "Finishing"] as const;
const musicStagesSchema = z.array(z.object({ id: z.string(), label: z.string() }));
const musicCardSchema = z.object({
  conversation_id: z.string().nullable().optional(), made_from_file: z.boolean().optional(), note: z.string().nullable().optional(), genre_check: z.object({ on_genre: z.boolean().nullable(), tempo_kept: z.boolean().nullable(), key_kept: z.boolean().nullable(), score: z.number().nullable() }).nullable().optional(),
  id: z.string(), state: z.enum(["queued", "running", "done", "failed", "cancelled"]), stage: z.string().nullable(), stage_label: z.string(),
  task: z.string(),
  sound: z.object({ loop: z.boolean(), surprise: z.boolean(), engine: z.literal("sfx").optional().describe("Set when the sound-effects model (Stable Audio 3 Small-SFX, Powered by Stability AI) made it."), looped: z.boolean().optional().describe("False when this computer had no audio tool to make the loop seamless."), asked: z.string().optional().describe("The person's own words, set only when Home expanded a short sound request into a fuller description."), trimTo: z.number().optional(), trimmed: z.boolean().optional().describe("False when this computer had no audio tool to cut the sound to the length asked."), takes: z.object({ group: z.string(), index: z.number().int(), total: z.number().int() }).nullable().optional() }).nullable(),
  speech: z.object({ voice_name: z.string(), note: z.string().optional().describe("One line naming the delivery words the voice cannot do, which were read plainly. Absent when every word was used.") }).nullable().optional(),
  score: z.object({ source_title: z.string(), notes: z.array(z.object({ start: z.number(), end: z.number(), pitch: z.number(), velocity: z.number() })), tempo_bpm: z.number(), note_count: z.number(), midi_url: z.string().nullable(), media_id: z.string().nullable() }).nullable().optional(),
  fit_ask: z.object({ job_id: z.string(), picked: z.string().nullable(), actual: z.string().nullable() }).nullable().describe("Set while this card is asking whether to make it now with the level it can run at (TIER-PRIO-07; `picked` and `actual` are the level names the buttons use) and this person may answer: POST /api/ai/jobs/{job_id}/fit-answer with allow or wait. Null otherwise."),
  cut: z.enum(["asked", "ceiling"]).nullable(), max_seconds: z.number().nullable(),
  progress: z.number(), eta_seconds: z.number().nullable(), position: z.number().nullable(), error_line: z.string().nullable(), error_code: z.string().nullable().optional().describe("Why a failed card failed, as a stable code (for example duration_too_long). Screens word it and offer the fix for the code; error_line is the plain sentence for clients that do not."),
  stages: musicStagesSchema, stage_index: z.number().int().min(0), started_at: z.number(),
  making_version: z.object({ stage_label: z.string(), progress: z.number(), eta_seconds: z.number().nullable(), position: z.number().nullable() }).nullable(),
  seed: z.number().nullable().describe("The seed of the take or version on show; the same seed with the same words makes a very similar song."),
  takes: z.object({ group: z.string(), index: z.number().int(), total: z.number().int() }).nullable().describe("Set when this song was asked for as several takes: the card's versions are the takes."),
  takes_stopped: z.object({ code: z.string(), took: z.number().int(), wanted: z.number().int() }).nullable().optional().describe("Set when a request for several takes ended early: the next take could not start."),
  takes_stopped_line: z.string().nullable().optional().describe("The plain sentence the card shows for takes_stopped."),
  cover_pending: z.boolean(), cover_url: z.string().nullable(), cover_versions: z.array(z.object({ id: z.string(), url: z.string() })),
  timed_lyrics: z.array(z.object({ t: z.number(), line: z.string(), section: z.string().nullable(), secondary: z.string().optional(), pronunciation: z.string().optional(), words: z.array(z.object({ t: z.number(), end: z.number(), text: z.string() })).optional().describe("Each word with its start and end in seconds, when the song's words were timed (MUSIC-GEN-20b); absent on a line without word timing.") })).nullable(),
  versions: z.array(versionSchema.extend({ media_id: z.string().nullable() })), current_id: z.string().nullable(), length: z.enum(["quick", "full"]), quality: z.enum(["quick", "detailed", "max"]), boost_offered: z.boolean(), max_offered: z.boolean().describe("Whether this person is shown Max on the Quality control: the engine offers a Max maker, they hold Max and the age band reaches it."), max_installed: z.boolean().describe("Whether the Max music models are installed. A Max song made without them runs as Boost, so the card disables Max until they are."), title: z.string().nullable(), description: z.string().nullable(), asked: z.string().nullable().optional().describe("The person's own idea, set only when Home replaced it with the writer's style description; description then holds that style."), lyrics: z.string().nullable(), duration_s: z.number().nullable(),
});
const cardSchema = z.union([musicCardSchema, lockedCardSchema]);
const NO_STORE = { "cache-control": "private, no-store" } as const;
const lockedJob = (actor: PersonRow, job: MusicJob) => musicJobLockState(job, actor) !== "open";
const hiddenSong = (c: any) => c.json({ error: "That song isn't available any more. Ask for it again." }, 404, NO_STORE);
export function musicFileUrl(job: MusicJob): string { return `/api/music/jobs/${encodeURIComponent(job.id)}/files/${encodeURIComponent(job.fileId!)}`; }
const MUSIC_STAGE_LABELS: Record<string, string> = {
  load: "Loading", loading: "Loading", starting: "Loading", effect: "Changing the sound",
  splitting: "Making", voice_convert: "Making", "voice-convert": "Making", pitch: "Making", converting: "Making", mix: "Mixing",
  plan: "Planning", planning: "Planning", lm: "Planning",
  making: "Making", dit: "Making", music: "Making", generating: "Making",
  vae: "Mixing", decoding: "Mixing", mixing: "Finishing", encoding: "Finishing", save: "Finishing", saving: "Finishing",
  paused: jobQueueCopy("paused_chat", "paused_chat", null, null, "adult"),
};
const MUSIC_STAGE_INDEX: Record<string, number> = {
  load: 1, loading: 1, starting: 1, effect: 3, plan: 2, planning: 2, lm: 2, splitting: 3, voice_convert: 3, "voice-convert": 3, pitch: 3, converting: 3, mix: 4,
  dit: 3, making: 3, music: 3, generating: 3,
  vae: 4, decoding: 4, mixing: 5, encoding: 5, save: 5, saving: 5,
};
const lastKnownMusicStage = new Map<string, number>();
export function musicStageIndex(job: MusicJob): number {
  const request = (job.request ?? {}) as { sound?: boolean };
  const stageCount = request.sound ? soundStages.length : stages.length;
  if (job.state === "queued" || job.stage === "queued") { lastKnownMusicStage.set(job.id, 0); return 0; }
  if (job.state === "done") { lastKnownMusicStage.set(job.id, stageCount - 1); return stageCount - 1; }
  if (request.sound) {
    const index = job.stage && ["loading", "starting"].includes(job.stage) ? 1
      : job.stage && ["saving", "encoding", "mixing", "decoding", "vae"].includes(job.stage) ? 3 : 2;
    const soundIndex = Math.max(lastKnownMusicStage.get(job.id) ?? 0, index);
    lastKnownMusicStage.set(job.id, soundIndex);
    return soundIndex;
  }
  const known = job.stage ? MUSIC_STAGE_INDEX[job.stage] : undefined;
  if (known !== undefined) {
    const index = Math.max(lastKnownMusicStage.get(job.id) ?? 0, known);
    lastKnownMusicStage.set(job.id, index);
    if (lastKnownMusicStage.size > 500) lastKnownMusicStage.delete(lastKnownMusicStage.keys().next().value!);
    return index;
  }
  return lastKnownMusicStage.get(job.id) ?? 0;
}
export function musicStageLabel(job: MusicJob, audience: "adult" | "child" = "adult"): string {
  if (job.stage == null || job.stage === "") return "";
  const hold = job.stage.startsWith("held:") ? job.stage.slice(5) : null;
  const request = (job.request ?? {}) as { waited_note?: string; sound?: boolean };
  const waited = request.waited_note;
  if (waited && !hold && (job.state === "queued" || job.state === "running")) return waited;
  if (hold === "tier_ask" && audience === "adult") { const line = pendingFitAsk(job.id)?.line; if (line) return line; }
  if (hold && PERSISTED_HOLDS.includes(hold)) return jobQueueCopy("queued", hold as PersistedHold, job.position, null, audience);
  if (job.state === "queued" && job.stage === "queued") return jobQueueCopy("queued", "queue", job.position, null, audience);
  if (job.stage === "paused") return jobQueueCopy("paused_chat", "paused_chat", null, null, audience);
  if (job.stage === "longer") return ["queued", "running"].includes(job.state) ? "Making it longer so every line fits" : "";
  if (job.stage === "retake") return ["queued", "running"].includes(job.state) ? "Making it again" : "";
  if (request.sound) {
    if (job.state !== "running") return "";
    if (["loading", "starting"].includes(job.stage)) return "Loading";
    if (["saving", "encoding", "mixing", "decoding", "vae"].includes(job.stage)) return "Finishing";
    return "Making";
  }
  const label = MUSIC_STAGE_LABELS[job.stage];
  if (!label || job.state !== "running") return "";
  return label;
}
/** MUSIC-GEN-17: the card shows the words the engine sang (its own `lrc`, squeezed lines left out), else the words sent. */
function cardLyricsOf(job: MusicJob): string | null {
  const words = job.request.lyrics ?? null;
  if (!job.lrc || !words || job.request.instrumental) return words;
  const sung = sungLyricsFromLrc(job.lrc, job.durationS);
  const timed = sungLyricsFromLrc(job.lrc, null, { keepSqueezed: true });
  return sung.length && sung.length < timed.length ? withoutLastLines(words, timed.length - sung.length) : words;
}
export async function musicCardView(actor: PersonRow, input: Omit<MusicJob, "coverJobId" | "coverFileId"> & Partial<Pick<MusicJob, "coverJobId" | "coverFileId">>, pre?: MusicCardPreload & { pictureReady?: boolean }) {
  const root: MusicJob = { coverJobId: null, coverFileId: null, ...input };
  if (root.request.score) {
    const score = root.request.score; const open = !!root.fileId && !!db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.id, root.fileId), eq(attachments.ownerPersonId, actor.id), isNull(attachments.deletedAt))).get();
    const media = open && root.fileId ? promoteMadeMusicFile(actor, root.fileId) : null;
    return { id: root.id, task: "score", state: root.state, stage: root.stage, stage_label: root.state === "queued" ? "Waiting for a turn" : root.state === "running" ? "Getting the notes" : root.state === "done" ? "Ready" : root.errorLine ?? "The score could not be made.", stages: [{ id: "queued", label: "Queued" }, { id: "transcribing", label: "Getting the notes" }, { id: "ready", label: "Ready" }], stage_index: root.state === "done" ? 2 : root.state === "running" ? 1 : 0, started_at: Date.parse(root.createdAt), cover_pending: false, cover_url: null, cover_versions: [], conversation_id: root.conversationId, made_from_file: false, progress: root.progress, eta_seconds: root.etaSeconds, position: null, error_line: root.errorLine, sound: null, speech: null, score: { source_title: score.sourceTitle, notes: score.notes, tempo_bpm: score.tempoBpm, note_count: score.noteCount, midi_url: open && root.fileId ? `/api/files/${encodeURIComponent(root.fileId)}/content` : null, media_id: media?.id ?? null }, seed: null, takes: null, fit_ask: null, cut: null, max_seconds: null, making_version: null, versions: [], current_id: null, length: "full" as const, quality: "quick" as const, boost_offered: false, max_offered: false, max_installed: false, title: null, description: null, lyrics: null, timed_lyrics: null, duration_s: null };
  }
  if (root.request.speech) {
    const speech = root.request.speech;
    const open = !!root.fileId && !!db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.id, root.fileId), eq(attachments.ownerPersonId, actor.id), isNull(attachments.deletedAt))).get();
    return { id: root.id, task: "speech", state: root.state, stage: root.stage, stage_label: root.state === "queued" ? "Waiting to speak" : root.state === "running" ? "Speaking your script" : root.state === "done" ? "Ready" : root.errorLine ?? "The recording could not be made.", stages: [{ id: "queued", label: "Queued" }, { id: "speaking", label: "Speaking" }, { id: "ready", label: "Finishing" }], stage_index: root.state === "done" ? 2 : root.state === "running" ? 1 : 0, started_at: Date.parse(root.createdAt), cover_pending: false, cover_url: null, cover_versions: [], conversation_id: root.conversationId, made_from_file: false, progress: root.progress, eta_seconds: root.etaSeconds, position: root.position, error_line: root.errorLine, sound: null, speech: { voice_name: speech.voiceName, ...(speech.note ? { note: speech.note } : {}) }, seed: null, takes: null, fit_ask: null, cut: null, max_seconds: null, making_version: null, versions: open && root.fileId ? [{ id: root.fileId, label: "Speech", url: `/api/files/${encodeURIComponent(root.fileId)}/content`, has_file: true, media_type: "audio/wav", seed: null, media_id: null }] : [], current_id: open ? root.fileId : null, length: "quick" as const, quality: "quick" as const, boost_offered: false, max_offered: false, max_installed: false, title: "Your speech", description: speech.voiceName, lyrics: null, timed_lyrics: null, duration_s: root.durationS };
  }
  // A finished split is one card that steps through its tracks (vocals, drums, bass, other), each with its own Download and Share.
  const stemOrder: Record<string, number> = { vocals: 0, drums: 1, bass: 2, other: 3 };
  const stemName = (job: MusicJob) => (job.request.title?.match(/\(([^)]+)\)$/)?.[1] ?? "").toLowerCase();
  const stemSet = root.task === "stems" && root.conversationId && root.parentFileId
    ? (pre ? pre.jobs(root.conversationId, root.temporary) : jobsForConversation(actor, root.conversationId, root.temporary))
      .filter((job) => job.task === "stems" && job.state === "done" && job.parentFileId === root.parentFileId && job.request.stemsOf === root.request.stemsOf && !!job.fileId)
      .sort((a, b) => (stemOrder[stemName(a)] ?? 9) - (stemOrder[stemName(b)] ?? 9))
    : [];
  const versions = stemSet.length ? stemSet : musicVersions(actor, root, pre);
  const current = stemSet.length ? stemSet[0] : [...versions].sort((a, b) => (b.chosenAt ?? b.createdAt).localeCompare(a.chosenAt ?? a.createdAt) || b.id.localeCompare(a.id))[0];
  const shown = current ?? root;
  const versionLabel = (job: MusicJob, index: number) => stemSet.length ? stemName(job).replace(/^./, (c) => c.toUpperCase()) : job.request.takes && !job.request.effect ? `Take ${job.request.takes.index + 1}` : `Version ${index + 1}${job.request.effect && isEffectChange(job.request.effect.change) ? ` (${EFFECT_LABELS[job.request.effect.change]})` : ""}`;
  let covers: { id: string; url: string }[] = [];
  if (shown.coverFileId && shown.conversationId) {
    try { covers = listVersions(actor, shown.conversationId, shown.coverFileId).map(({ id, url }) => ({ id, url })); } catch { /* A deleted cover leaves the song playable. */ }
  }
  let coverPending = false;
  if (root.state === "done" && shown.state === "done" && !shown.coverFileId && !shown.temporary && shown.conversationId && shown.turnId && !pictureDenial(musicRouteAudience(actor)) && (pre?.pictureReady ?? await pictureEngineReady())) {
    const picture = shown.coverJobId ? getPictureJob(actor, shown.coverJobId) : null;
    coverPending = shown.coverJobId
      ? picture?.state === "queued" || picture?.state === "running"
      : Date.now() - Date.parse(shown.updatedAt) < 30_000;
  }
  // A remix, extension or new length that is still being made is a job without a file yet, so it is in no version list: say so on the card.
  const familyFiles = new Set(versions.map((job) => job.fileId).filter((id): id is string => !!id));
  const pending = root.task === "stems" || !root.conversationId ? null
    : (pre ? pre.jobs(root.conversationId, root.temporary) : jobsForConversation(actor, root.conversationId, root.temporary)).find((job) => (job.state === "queued" || job.state === "running") && job.task !== "stems" && job.id !== root.id && ((!!job.parentFileId && familyFiles.has(job.parentFileId)) || (!!root.request.takes && job.request.takes?.group === root.request.takes.group)));
  const makingVersion = pending ? { stage_label: musicStageLabel(pending, laneOf(musicRouteAudience(actor)) === "child" ? "child" : "adult"), progress: pending.progress, eta_seconds: pending.etaSeconds, position: pending.position } : null;
  // TIER-HOME-03: the song card offers Boost when the engine has a Detailed maker and this person may use Boost (music has no Max maker yet).
  const engine = await musicEngineStatus();
  const boostOffered = !!engine?.quality.includes("detailed") && authorizeTier({ person: actor, category: "music", requested: "boost" }).tier === "boost";
  // MUSIC-MAX-01: Max follows Boost's gate (grant, age band, level switch) and is shown only when the engine lists a Max maker.
  const maxShown = maxOffered(actor, "music", undefined, musicMaxOffered(engine));
  const takesStopped = [root, ...versions].map((j) => j.request.takesStopped).find(Boolean) ?? null;
  return {
    stages: (root.request.sound ? soundStages : stages).map((label, index) => ({ id: (root.request.sound ? ["queued", "model", "making", "finishing"] : ["queued", "model", "planning", "making", "mixing", "finishing"])[index]!, label })),
    stage_index: musicStageIndex(root), started_at: Date.parse(root.createdAt),
    cover_pending: coverPending,
    making_version: makingVersion,
    cover_url: covers.at(-1)?.url ?? null, cover_versions: covers,
    conversation_id: root.temporary ? null : root.conversationId, made_from_file: root.request.ownedFile === true, note: root.request.note ?? null, genre_check: root.request.genreCheck ? { on_genre: root.request.genreCheck.onGenre, tempo_kept: root.request.genreCheck.tempoKept, key_kept: root.request.genreCheck.keyKept, score: root.request.genreCheck.score } : null,
    id: root.id, task: root.task, state: root.state, stage: root.stage, stage_label: musicStageLabel(root, laneOf(musicRouteAudience(actor)) === "child" ? "child" : "adult"), progress: root.progress,
    sound: root.request.sound ?? null,
    // MP-05: the seed of the take on show and, for a request of several takes, which group it is (one card steps through the takes).
    seed: (current ?? root).seed ?? null, takes: root.request.takes ?? null,
    takes_stopped: takesStopped, takes_stopped_line: takesStopped ? takesStoppedLine(takesStopped, !!root.request.sound) : null,
    fit_ask: root.state === "queued" && laneOf(musicRouteAudience(actor)) !== "child" ? answerableFitAsk(actor, root.id) : null,
    cut: (current ?? root).request.cut ?? null, max_seconds: (current ?? root).request.max_seconds ?? null,
    eta_seconds: root.etaSeconds, position: root.position, error_line: root.errorLine, error_code: root.errorCode ?? null,
    versions: versions.map((job, index) => {
      const open = !!job.fileId && !!openMusicFile(actor, job, job.fileId);
      const mediaId = open && job.fileId ? promoteMadeMusicFile(actor, job.fileId)?.id ?? null : null;
      return { id: job.fileId!, label: versionLabel(job, index), url: musicFileUrl(job), has_file: open, media_type: "audio/mp4", seed: job.seed ?? null, media_id: mediaId };
    }),
    current_id: current?.fileId ?? null, length: lengthOf((current ?? root).request, (current ?? root).durationS),
    quality: (current ?? root).request.quality === "max" ? "max" as const : (current ?? root).request.quality === "detailed" ? "detailed" as const : "quick" as const, boost_offered: boostOffered, max_offered: maxShown, max_installed: musicMaxInstalled(engine), title: current?.request.title ?? root.request.title ?? null,
    description: current?.request.description ?? root.request.description ?? null,
    asked: (current ?? root).request.asked ?? null,
    timed_lyrics: (() => {
      if (root.request.ownedFile) return null;
      const timed = timedLyricsFor(shown);
      const language = translationLanguage(actor);
      if (!timed || !language || !shown.fileId) return timed;
      const texts = timed.map((line) => line.line);
      const translated = cachedMadeTranslation(shown.fileId, language, texts);
      const pronounced = cachedMadePronunciation(shown.fileId, texts);
      if (shown.state === "done" && !pronounced && linesNeedingPronunciation(texts).length) void fillMadePronunciation(shown.fileId, texts).catch(() => {});
      if (translated?.length === timed.length) return withTranslation(timed, translated, pronounced);
      if (shown.state === "done") void fillMadeTranslation(shown.fileId, language, texts, [current?.request.title ?? root.request.title].filter((t): t is string => !!t?.trim())).catch(() => {});
      return timed;
    })(),
    lyrics: root.request.ownedFile ? null : cardLyricsOf(shown), duration_s: current?.durationS ?? root.durationS,
  };
}
/** Why the next take of a multi-take request was not made, in plain words; a sound says "sound" where the song wording says "song". */
export function takesStoppedLine(stopped: { code: string; took: number }, isSound: boolean): string {
  const n = stopped.took + 1;
  const why = stopped.code === "already_making" ? "You already had a song being made. Wait for it to finish, then ask again."
    : stopped.code === "storage_full" ? "Your storage is full. Delete some files in Settings, System, Storage and backups, then try again."
    : stopped.code === "no_memory" ? "The computer was low on memory."
    : "Something went wrong. Ask again in a minute.";
  const line = `Take ${n} was not made. ${why}`;
  return isSound ? soundWording(line) : line;
}
async function musicCardOrLocked(actor: PersonRow, job: MusicJob) {
  return lockedJob(actor, job) ? lockedMusicTile(job) : musicCardView(actor, job);
}
/** UI-U6: no answer is unreachable; not installed, off or unsupported is not_installed; an installed engine that cannot take a job yet is starting. */
function musicEngineState(engine: Awaited<ReturnType<typeof musicEngineStatus>>, ready: boolean): "ready" | "starting" | "not_installed" | "unreachable" {
  if (ready) return "ready";
  if (!engine) return "unreachable";
  return engine.state === "not-installed" || engine.state === "off" || engine.state === "unsupported" ? "not_installed" : "starting";
}
const statusRoute = createRoute({ method: "get", path: "/status", tags: ["Music"], summary: "Whether this person can make songs now", middleware: newSongMiddleware,
  responses: { 200: { content: { "application/json": { schema: z.object({ can_make: z.boolean(), engine_ready: z.boolean(), engine_state: z.enum(["ready", "starting", "not_installed", "unreachable"]).describe("Why songs can or cannot be made: ready, the engine is loading (starting), no music model is installed (not_installed), or the engine does not answer (unreachable)."), sound_model: z.boolean().describe("The sound-effects model (Powered by Stability AI) is installed and ready, so sounds up to 47 seconds are made with it."), can_make_sound: z.boolean().describe("A sound can be made now, with the sound-effects model or the music model."), limits: z.object({ min_seconds: z.number(), max_seconds: z.number() }).nullable(), file_effects: z.boolean().describe("Whether this computer has the audio tool (ffmpeg) the Studio effects and wav/flac downloads need."), tiers: z.array(z.enum(["standard", "boost", "max"])).describe("The quality levels this person can ask for now (Standard always; Boost and Max follow the song card's gates).") }) } }, description: "Music capability." }, ...refusals } });
musicRoutes.openapi(statusRoute, async (c) => {
  const actor = c.get("person");
  const engine = await musicEngineStatus(); const ready = musicStatusReady(engine);
  // The same gates as the song card's levels (TIER-HOME-03, MUSIC-MAX-01), so the composer's Quality chip offers only what works.
  const boost = !!engine?.quality.includes("detailed") && authorizeTier({ person: actor, category: "music", requested: "boost" }).tier === "boost";
  const max = maxOffered(actor, "music", undefined, musicMaxOffered(engine));
  const tiers: Array<"standard" | "boost" | "max"> = ["standard", ...(boost ? ["boost" as const] : []), ...(max ? ["max" as const] : [])];
  const soundModel = soundStatusReady(await soundEngineStatus());
  // A teen or child (the one other person this door admits, for one new song) is told only about songs at Standard: no sounds, no file effects, no higher level.
  if (laneOf(musicRouteAudience(actor)) !== "adult") return c.json({ can_make: ready, engine_ready: ready, engine_state: musicEngineState(engine, ready), sound_model: false, can_make_sound: false, limits: engine?.limits ?? null, file_effects: false, tiers: ["standard" as const] }, 200);
  return c.json({ can_make: ready, engine_ready: ready, engine_state: musicEngineState(engine, ready), sound_model: soundModel, can_make_sound: ready || soundModel, limits: engine?.limits ?? null, file_effects: musicAudioTools().ffmpeg !== null, tiers }, 200);
});
const listRoute = createRoute({ method: "get", path: "/jobs", tags: ["Music"], summary: "The owner's songs, newest first", middleware: ownSongViewMiddleware,
  responses: { 200: { content: { "application/json": { schema: z.array(cardSchema) } }, description: "Up to 40 song cards." }, ...refusals } });
musicRoutes.openapi(listRoute, async (c) => {
  const actor = c.get("person");
  maybeBackfillCovers(actor, "songs");
  const trashed = new Set(db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.ownerPersonId, actor.id), isNotNull(attachments.deletedAt))).all().map((r) => r.id));
  const jobs = jobsForPerson(actor, 40, "song").filter((job) => (laneOf(musicRouteAudience(actor)) === "adult" || !!job.request.minor) && !job.request.sound && !job.request.speech && !(job.request.takes && job.request.takes.index > 0) && (!job.fileId || !trashed.has(job.fileId)));
  const locks = new Map(jobs.map((job) => [job.id, lockedJob(actor, job)] as const));
  const visible = jobs.filter((job) => !locks.get(job.id));
  const locked = jobs.filter((job) => locks.get(job.id));
  const pre = { ...preloadMusicCards(actor, visible), pictureReady: visible.length ? await pictureEngineReady() : false };
  return c.json([...(locked.length ? [lockedMusicTile(locked[0]!)] : []), ...await Promise.all(visible.map((job) => musicCardView(actor, job, pre)))], 200);
});
const getRoute = createRoute({ method: "get", path: "/jobs/{id}", tags: ["Music"], summary: "The owner's song card", middleware: ownSongViewMiddleware, request: { params },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "Progress and versions." }, ...refusals } });
musicRoutes.openapi(getRoute, async (c) => {
  const actor = c.get("person"); const job = getMusicJobFor(actor, c.req.valid("param").id);
  if (!job) return c.json({ error: "That song isn't available any more. Ask for it again." }, 404) as never;
  if (lockedJob(actor, job)) return c.json(lockedMusicTile(job), 200) as never;
  return c.json(await musicCardOrLocked(actor, job), 200);
});
const scoreRoute = createRoute({ method: "post", path: "/jobs/{id}/score", tags: ["Music"], summary: "Get a MIDI score for a song version", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ file_id: z.string().min(1).max(80) }) } } } }, responses: { 201: { content: { "application/json": { schema: cardSchema } }, description: "The score card." }, ...refusals, ...errorResponses({ 404: "The song was not found", 409: "The song is still being made", 503: "Score transcription is not installed" }) } });
musicRoutes.openapi(scoreRoute, async (c) => {
  const actor = c.get("person"), { file_id } = c.req.valid("json"), songId = c.req.valid("param").id;
  const song = getMusicJobFor(actor, songId); if (!song) return c.json({ error: "That song is not available any more. Ask for it again." }, 404) as never;
  const conversation = resolveOrCreateConversation(actor, "chat", song.conversationId ?? undefined, {});
  if (!conversation.ok) return c.json({ error: "Home could not start that score. Try again." }, 503) as never;
  const turnId = newConversationTurnId();
  const started = await startScoreJob({ actor, songId, fileId: file_id, conversationId: conversation.value.id, turnId });
  if (!started.ok) return c.json({ error: started.line }, started.status) as never;
  logTurn(actor, "chat", "Get the score", { reply: { text: "Getting the score." }, source: "plugin", plugin_id: "get_score", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
  return c.json(await musicCardView(actor, started.job), 201);
});
musicRoutes.openapi(createRoute({ method: "get", path: "/score/status", tags: ["Music"], summary: "Check score engine availability", middleware: viewMiddleware, responses: { 200: { content: { "application/json": { schema: z.object({ installed: z.boolean() }) } }, description: "Score engine availability." }, ...refusals } }), async (c) => c.json({ installed: await scoreEngineReady() }, 200));
const coverRoute = createRoute({ method: "post", path: "/jobs/{id}/cover", tags: ["Music"], summary: "Make a new cover for the shown song", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ prompt: z.string().trim().min(3).max(1200).optional() }) } } } }, responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The song card." }, ...refusals, ...errorResponses({ 409: "The song or its cover is still being made" }) } });
musicRoutes.openapi(coverRoute, async (c) => {
  const actor = c.get("person"); const root = getMusicJobFor(actor, c.req.valid("param").id);
  if (!root) return c.json({ error: "That song isn't available any more. Ask for it again." }, 404) as never;
  if (lockedJob(actor, root)) return hiddenSong(c) as never;
  const current = musicVersions(actor, root).sort((a, b) => (b.chosenAt ?? b.createdAt).localeCompare(a.chosenAt ?? a.createdAt) || b.id.localeCompare(a.id))[0] ?? root;
  if (current.state !== "done") return c.json({ error: "The song is still being made. Try New cover when it is ready." }, 409) as never;
  const { prompt } = c.req.valid("json");
  if (prompt && refusePrompt(prompt, { lane: laneOf(musicRouteAudience(actor)) })) return c.json({ error: "That cover request can't be used. Try a different description." }, 403) as never;
  if (await startSongCover(actor, current, prompt ? { prompt: `${prompt}. Album cover art for ${current.request.title ?? "this song"}. No text, no letters.` } : {}) === "busy") return c.json({ error: "A cover is already being made. It will show in a moment." }, 409) as never;
  return c.json(await musicCardView(actor, getMusicJobFor(actor, root.id) ?? root), 200);
});

const reviseRoute = createRoute({ method: "post", path: "/jobs/{id}/revise", tags: ["Music"], summary: "Make a new version of the song with a style change", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ change: z.string().trim().min(3).max(600), file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The card with a new version coming." }, 422: { description: "The requested edit cannot be made." }, ...refusals } });
musicRoutes.openapi(reviseRoute, async (c) => {
  const actor = c.get("person"); const { change, file_id } = c.req.valid("json");
  const source = getMusicJobFor(actor, c.req.valid("param").id); if (source && lockedJob(actor, source)) return c.json({ error: LOCKED_MUSIC_START_LINE, code: "locked", locked: true }, 423) as never;
  let description = "";
  const result = await runSongEdit({ actor, jobId: c.req.valid("param").id, fileId: file_id,
    input: (source) => { description = `${source.request.description.trim()}. Change: ${change}`.slice(0, 1200); return { change: "remake", description }; },
    // The revised prompt is the source of truth for both the stored request and the Stack body.
    patch: (plan) => { plan.request.description = description; plan.body.caption = description; } });
  return result.ok ? c.json(await musicCardView(actor, result.root), 200) : refuseWith(c, result) as never;
});

const extendRoute = createRoute({ method: "post", path: "/jobs/{id}/extend", tags: ["Music"], summary: "Extend a song at its start or end", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ add_s: z.number().int().min(5).max(120), at: z.enum(["start", "end"]), file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The extended song card." }, 422: { description: "The requested extension cannot be made." }, ...refusals } });
musicRoutes.openapi(extendRoute, async (c) => {
  const actor = c.get("person"), { add_s, at, file_id } = c.req.valid("json");
  const result = await runSongEdit({ actor, jobId: c.req.valid("param").id, fileId: file_id, input: () => ({ change: "extend", seconds: add_s, at }) });
  return result.ok ? c.json(await musicCardView(actor, result.root), 200) : refuseWith(c, result) as never;
});
const repaintRoute = createRoute({ method: "post", path: "/jobs/{id}/repaint", tags: ["Music"], summary: "Redo a selected part of a song", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ from_s: z.number().finite().min(0), to_s: z.number().finite().positive(), lyrics: z.string().max(4000).optional(), file_id: z.string().min(1).max(80).optional() }).refine((body) => body.to_s > body.from_s, "to_s must be after from_s") } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The repainted song card." }, 422: { description: "The requested edit cannot be made." }, ...refusals } });
musicRoutes.openapi(repaintRoute, async (c) => {
  const actor = c.get("person"), { from_s, to_s, lyrics, file_id } = c.req.valid("json");
  const result = await runSongEdit({ actor, jobId: c.req.valid("param").id, fileId: file_id, input: () => ({ change: "rewrite_section", from_s, to_s, ...(lyrics !== undefined ? { lyrics: lyrics.slice(0, 1200) } : {}) }) });
  return result.ok ? c.json(await musicCardView(actor, result.root), 200) : refuseWith(c, result) as never;
});
const restyleRoute = createRoute({ method: "post", path: "/jobs/{id}/restyle", tags: ["Music"], summary: "Restyle a song while keeping its tune", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ style: z.string().trim().min(1).max(200), strength: z.number().finite().min(0).max(1).optional(), lyrics: z.string().max(4000).optional(), file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The restyled song card." }, 422: { description: "The requested edit cannot be made." }, ...refusals } });
musicRoutes.openapi(restyleRoute, async (c) => {
  const actor = c.get("person"), { style, strength, lyrics, file_id } = c.req.valid("json");
  const result = await runSongEdit({ actor, jobId: c.req.valid("param").id, fileId: file_id, input: () => ({ change: "restyle", style, strength, ...(lyrics !== undefined ? { lyrics } : {}) }) });
  return result.ok ? c.json(await musicCardView(actor, result.root), 200) : refuseWith(c, result) as never;
});
// MUSIC-STUDIO-SONG: the Make a song page. It runs the same runGenerateMusic path as the generate_music tool, in a chat of its own
// (so the song shows in chat history like any song made there), and answers with the song card the page polls.
const makeSongBody = z.object({
  idea: z.string().trim().min(3).max(1200).describe("What the song is about and how it should sound."),
  lyrics: z.string().max(4000).optional().describe("The words to sing. Leave out for Home to write them."),
  instrumental: z.boolean().optional(), title: z.string().trim().min(1).max(200).optional(), length: z.enum(["quick", "full"]).optional(),
  language: z.string().max(20).regex(/^([a-z]{2,3}(-[A-Za-z]{2,4})?|unknown)$/).optional(),
  bpm: z.number().finite().min(20).max(300).optional(), key: z.string().max(20).optional(),
  takes: z.number().int().min(1).max(3).optional().describe("How many different takes to make, 1 to 3; they are made one after another and show as one song card."),
  seed: z.number().int().min(1).max(2147483646).optional().describe("The seed of the first take; leave out for a fresh one."),
  tier: z.enum(["standard", "boost", "max"]).optional().describe("The quality level; the same gate as the generate_music tool applies. Leave out for Standard."),
  song_style: z.string().optional().describe("A saved song style's id (starter or the person's own)."), band: z.string().optional().describe("A made band's id: make the song in that band's sound."),
});
const makeSongRoute = createRoute({ method: "post", path: "/songs", tags: ["Music"], summary: "Make a song from the Make a song page", middleware: newSongMiddleware,
  request: { body: { content: { "application/json": { schema: makeSongBody } } } },
  responses: { 201: { content: { "application/json": { schema: cardSchema } }, description: "The song card, still being made." }, 422: { description: "The song cannot be made as asked." }, ...refusals, ...errorResponses({ 503: "No music model is installed or the computer cannot make songs now" }) } });
musicRoutes.openapi(makeSongRoute, async (c) => {
  const actor = c.get("person"); const body = c.req.valid("json");
  const engine = await musicEngineStatus();
  if (!musicStatusReady(engine)) return c.json({ error: plainMusicFailure("not_installed") }, 503) as never;
  const args: Record<string, unknown> = { description: body.idea, ...(body.lyrics?.trim() ? { lyrics: body.lyrics } : {}), ...(body.instrumental ? { instrumental: true } : {}),
    ...(body.title ? { title: body.title } : {}), ...(body.length ? { length: body.length } : {}), ...(body.language ? { language: body.language } : {}), ...(body.bpm !== undefined ? { bpm: body.bpm } : {}),
    ...(body.key?.trim() ? { key: body.key.trim() } : {}), ...(body.takes && body.takes > 1 ? { takes: body.takes } : {}), ...(body.seed ? { seed: body.seed } : {}), ...(body.tier && body.tier !== "standard" ? { tier: body.tier } : {}), ...(body.song_style ? { song_style: body.song_style } : {}), ...(body.band ? { band: body.band } : {}) };
  if (!generateMusicArgs.safeParse(args).success) return c.json({ error: "That song request is not valid. Check the tempo, the key and the style, then try again." }, 422) as never;
  // A teen or child makes one plain song: no saved style, band, extra takes or higher level, refused here before anything of theirs is looked up.
  if (laneOf(musicRouteAudience(actor)) !== "adult" && (body.song_style || body.band || (body.takes ?? 1) > 1 || (body.tier && body.tier !== "standard"))) return c.json({ error: MUSIC_DENIAL_LINE.minor }, 422) as never;
  const refusal = musicRefusalFor(musicRouteAudience(actor), args, { newSong: true });
  if (refusal) return c.json({ error: refusal.line }, 403) as never;
  let asked: string | undefined;
  // A teen's or child's words are written inside the tool, after the child's rewrite and under the lane's floors, never here on the person's own words.
  if (!body.instrumental && !body.lyrics?.trim() && laneOf(musicRouteAudience(actor)) === "adult") {
    const written = await writeSong({ idea: body.idea, seconds: (body.length ?? householdSongLength()) === "quick" ? 45 : 180, language: body.language, title: body.title, bpm: body.bpm, key: body.key?.trim() || undefined, allowReferences: mediaBandOf(actor) === "adult" });
    if (!written.ok) return c.json({ error: written.line }, written.code === "refused" ? 422 : 503) as never;
    const applied = applyWrittenSong(args as typeof args & { description: string; lyrics?: string; instrumental?: boolean; title?: string; language?: string; bpm?: number; key?: string }, written.song, body.idea);
    Object.assign(args, applied.value);
    asked = applied.asked;
  }
  const sound = resolveSound(actor, { song_style: body.song_style, band: body.band });
  if (!sound.ok) return c.json({ error: sound.line }, 422) as never;
  const conversation = resolveOrCreateConversation(actor, "chat", undefined, {});
  if (!conversation.ok) return c.json({ error: plainMusicFailure("failed") }, 503) as never;
  const turnId = newConversationTurnId();
  const state = { actor, persona: null, surface: "chat", speakerEvidence: null, planBasis: { surfaceClass: "written" }, plan: undefined, conversationId: conversation.value.id, turnId, temporary: false, ephemeral: false } as unknown as MusicToolInput["state"];
  const outcome = await runGenerateMusic({ state, args, callId: `page-${turnId}`, spoken: false, ...(asked ? { asked } : {}) });
  const jobId = (outcome.result?.data as { musicJobId?: string } | undefined)?.musicJobId;
  const job = jobId ? getMusicJobFor(actor, jobId) : null;
  if (!job) {
    const refused = (outcome.result?.data as { refused?: string } | undefined)?.refused;
    if (refused) return c.json({ error: (outcome.result?.reply?.text ?? "").replace(REFUSED_PREFIX, "") || plainMusicFailure("failed") }, 422) as never;
    return c.json({ error: plainMusicFailure(outcome.errorCode === "no_engine" ? "not_installed" : outcome.errorCode ?? "failed") }, outcome.failureKind === "bad_arguments" ? 422 : 503) as never;
  }
  // A teen's or child's own title is never copied into the chat record (rule 6a): their page request is logged as plain "Make a song".
  logTurn(actor, "chat", body.title && laneOf(musicRouteAudience(actor)) === "adult" ? `Make a song: ${body.title}` : "Make a song", { reply: { text: "Making your song." }, source: "plugin", plugin_id: "generate_music", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
  return c.json(await musicCardView(actor, job), 201);
});
const makeSoundRoute = createRoute({ method: "post", path: "/sounds", tags: ["Music"], summary: "Make a sound effect", middleware,
  request: { body: { content: { "application/json": { schema: makeSoundArgs } } } },
  responses: { 201: { content: { "application/json": { schema: cardSchema } }, description: "The sound card." }, 422: { description: "The sound cannot be made as asked." }, ...refusals, ...errorResponses({ 503: "No music model is installed or the computer cannot make sounds now" }) } });
musicRoutes.openapi(makeSoundRoute, async (c) => {
  const actor = c.get("person"), args = c.req.valid("json");
  if (!soundStatusReady(await soundEngineStatus()) && !musicStatusReady(await musicEngineStatus())) return c.json({ error: plainMusicFailure("not_installed") }, 503) as never;
  const refusal = musicRefusalFor(musicRouteAudience(actor), args);
  if (refusal) return c.json({ error: refusal.line }, 403) as never;
  const conversation = resolveOrCreateConversation(actor, "chat", undefined, {});
  if (!conversation.ok) return c.json({ error: plainMusicFailure("failed") }, 503) as never;
  const turnId = newConversationTurnId();
  const state = { actor, persona: null, surface: "chat", speakerEvidence: null, planBasis: { surfaceClass: "written" }, plan: undefined, conversationId: conversation.value.id, turnId, temporary: false, ephemeral: false } as unknown as MusicToolInput["state"];
  const outcome = await runMakeSound({ state, args, callId: `page-${turnId}`, spoken: false });
  const jobId = (outcome.result?.data as { musicJobId?: string } | undefined)?.musicJobId;
  const job = jobId ? getMusicJobFor(actor, jobId) : null;
  if (!job) {
    const refused = (outcome.result?.data as { refused?: string } | undefined)?.refused;
    if (refused) return c.json({ error: (outcome.result?.reply?.text ?? "").replace(REFUSED_PREFIX, "") || plainMusicFailure("failed") }, 422) as never;
    return c.json({ error: plainMusicFailure(outcome.errorCode === "no_engine" ? "not_installed" : outcome.errorCode ?? "failed") }, outcome.failureKind === "bad_arguments" ? 422 : 503) as never;
  }
  logTurn(actor, "chat", "Make a sound", { reply: { text: "Making your sound." }, source: "plugin", plugin_id: "make_sound", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
  return c.json(await musicCardView(actor, job), 201);
});
const saveSoundRoute = createRoute({ method: "post", path: "/sounds/{id}/save", tags: ["Music"], summary: "Save a made sound to Sounds", middleware: viewMiddleware,
  request: { params }, responses: { 200: { content: { "application/json": { schema: z.object({ item_id: z.string() }) } }, description: "The saved sound." }, ...refusals } });
musicRoutes.openapi(saveSoundRoute, (c) => {
  const actor = c.get("person"), job = getMusicJobFor(actor, c.req.valid("param").id);
  if (job && lockedJob(actor, job)) return hiddenSong(c) as never;
  if (!job || job.task === "stems" || !job.request.sound || job.state !== "done" || !job.fileId) return c.json({ error: "No finished sound with that id." }, 404);
  const item = promoteMadeSoundFile(c.get("person"), job.fileId);
  return item ? c.json({ item_id: item.id }, 200) : c.json({ error: "That sound cannot be saved." }, 404);
});
const soundsRoute = createRoute({ method: "get", path: "/sounds", tags: ["Music"], summary: "List saved sounds", middleware: viewMiddleware,
  responses: { 200: { content: { "application/json": { schema: z.array(z.object({ id: z.string(), title: z.string(), duration_s: z.number().nullable(), file_id: z.string(), job_id: z.string().nullable(), src: z.string(), loop: z.boolean() })) } }, description: "Saved sound items." }, ...refusals } });
musicRoutes.openapi(soundsRoute, (c) => {
  const actor = c.get("person");
  maybeBackfillCovers(actor, "sounds");
  return c.json(savedMadeSounds(actor), 200);
});
const makeSpeechBody = z.object({ script: z.string().trim().min(1).max(4000), voice: z.string().min(1).max(500), delivery: z.string().max(240).optional() });
musicRoutes.openapi(createRoute({ method: "post", path: "/speeches", tags: ["Music"], summary: "Make a speech recording", middleware,
  request: { body: { content: { "application/json": { schema: makeSpeechBody } } } }, responses: { 201: { content: { "application/json": { schema: cardSchema } }, description: "The speech recording job." }, ...refusals, ...errorResponses({ 400: "Invalid script", 403: "The request is refused", 409: "A recording is already running", 422: "Unknown voice" }) } }), async (c) => {
  const actor = c.get("person"), body = c.req.valid("json");
  const conversation = resolveOrCreateConversation(actor, "chat", undefined, {});
  if (!conversation.ok) return c.json({ error: "Home could not start that recording. Try again." }, 503) as never;
  const turnId = newConversationTurnId();
  const started = await startSpeechJob({ actor, conversationId: conversation.value.id, turnId, args: body });
  if (!started.ok) return c.json({ error: started.line }, started.status) as never;
  logTurn(actor, "chat", "Make a speech recording", { reply: { text: "Making your speech recording." }, source: "plugin", plugin_id: "make_speech", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
  return c.json(await musicCardView(actor, started.job), 201);
});
musicRoutes.openapi(createRoute({ method: "get", path: "/speeches", tags: ["Music"], summary: "List speech recordings and jobs", middleware: viewMiddleware,
  responses: { 200: { content: { "application/json": { schema: z.array(cardSchema) } }, description: "The person's speech jobs." }, ...refusals } }), async (c) => {
  const actor = c.get("person"); const jobs = jobsForPerson(actor, 100, "speech").filter((job) => !!job.request.speech);
  return c.json(await Promise.all(jobs.map((job) => musicCardView(actor, job))), 200);
});
musicRoutes.openapi(createRoute({ method: "post", path: "/speeches/{id}/save", tags: ["Music"], summary: "Save a speech recording to Audio", middleware,
  request: { params }, responses: { 200: { content: { "application/json": { schema: z.object({ item_id: z.string() }) } }, description: "The saved speech item." }, ...refusals } }), (c) => {
  const actor = c.get("person"), job = getMusicJobFor(actor, c.req.valid("param").id);
  if (!job?.request.speech || job.state !== "done" || !job.fileId) return c.json({ error: "No finished speech recording with that id." }, 404);
  const item = promoteMadeSoundFile(actor, job.fileId);
  return item ? c.json({ item_id: item.id }, 200) : c.json({ error: "That recording cannot be saved." }, 404);
});
const takeSchema = z.object({ job_id: z.string(), index: z.number().int(), total: z.number().int(), state: z.enum(["queued", "running", "done", "failed", "cancelled"]), file_id: z.string().nullable(), src: z.string().nullable(), saved: z.boolean(), loop: z.boolean(), seconds: z.number().nullable() });
const soundTakesRoute = createRoute({ method: "get", path: "/sounds/takes/{group}", tags: ["Music"], summary: "The takes one sound request made", middleware: viewMiddleware,
  request: { params: z.object({ group: z.string().regex(/^snd-[a-z0-9]{6,32}$/) }) }, responses: { 200: { content: { "application/json": { schema: z.array(takeSchema) } }, description: "The takes in order; one that was deleted is left out." }, ...refusals } });
musicRoutes.openapi(soundTakesRoute, (c) => c.json(soundTakesOf(c.get("person"), c.req.valid("param").group), 200));
const addSoundToSongRoute = createRoute({ method: "post", path: "/sounds/{id}/add-to-song", tags: ["Music"], summary: "Lay a made sound into a song as a new version", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ song_id: z.string().min(1).max(80), start_s: z.number().finite().min(0).max(3600), file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The song's card with the new version shown." }, 422: { description: "The sound cannot be added as asked." }, ...refusals, ...errorResponses({ 503: "This computer cannot mix audio now" }) } });
musicRoutes.openapi(addSoundToSongRoute, async (c) => {
  const actor = c.get("person"), body = c.req.valid("json");
  const song = getMusicJobFor(actor, body.song_id); if (song && lockedJob(actor, song)) return c.json({ error: LOCKED_MUSIC_START_LINE, code: "locked", locked: true }, 423) as never;
  const sound = getMusicJobFor(actor, c.req.valid("param").id); if (sound && lockedJob(actor, sound)) return c.json({ error: LOCKED_MUSIC_START_LINE, code: "locked", locked: true }, 423) as never;
  const refusal = musicRefusalFor(musicRouteAudience(actor), { description: "add a sound to a song" });
  if (refusal) return c.json({ error: refusal.line }, 403) as never;
  const result = await addSoundToSong(actor, { soundJobId: c.req.valid("param").id, songId: body.song_id, fileId: body.file_id, startSeconds: body.start_s });
  return result.ok ? c.json(await musicCardView(actor, result.root), 200) : c.json({ error: result.line }, result.status) as never;
});
// Change a song's title, words, style, tempo or key: a new version on the same card; the earlier versions stay.
const detailsRoute = createRoute({ method: "post", path: "/jobs/{id}/details", tags: ["Music"], summary: "Make a new version of the song with a new title, words, style, tempo or key", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({
    title: z.string().trim().min(1).max(200).optional(), lyrics: z.string().max(4000).optional(), description: z.string().trim().min(3).max(1200).optional(),
    bpm: z.number().finite().min(20).max(300).optional(), key: z.string().max(20).regex(/^[A-G][#b]?\s?(major|minor|maj|min|m)?$/i).optional(), file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The card with a new version coming." }, 422: { description: "The requested edit cannot be made." }, ...refusals } });
musicRoutes.openapi(detailsRoute, async (c) => {
  const actor = c.get("person"); const { file_id, ...changes } = c.req.valid("json");
  const source = getMusicJobFor(actor, c.req.valid("param").id); if (source && lockedJob(actor, source)) return hiddenSong(c) as never;
  if (!Object.values(changes).some((v) => v !== undefined)) return c.json({ error: "Change at least one thing: the title, the words, the style, the tempo or the key." }, 422) as never;
  const result = await runSongEdit({ actor, jobId: c.req.valid("param").id, fileId: file_id, skipStems: true, input: () => ({ change: "remake", ...changes }) });
  return result.ok ? c.json(await musicCardView(actor, result.root), 200) : refuseWith(c, result) as never;
});
const stemsRoute = createRoute({ method: "post", path: "/jobs/{id}/stems", tags: ["Music"], summary: "Split the shown song into stems", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The card with stems coming." }, 422: { description: "The source cannot be split." }, ...refusals, ...errorResponses({ 503: "Stem splitting is unavailable" }) } });
musicRoutes.openapi(stemsRoute, async (c) => {
  const actor = c.get("person"); const root = getMusicJobFor(actor, c.req.valid("param").id); const { file_id } = c.req.valid("json");
  if (root && lockedJob(actor, root)) return c.json({ error: LOCKED_MUSIC_START_LINE, code: "locked", locked: true }, 423) as never;
  const versions = root ? musicVersions(actor, root).filter((j) => j.state === "done" && j.fileId && j.task !== "stems") : [];
  const source = (file_id ? versions.find((j) => j.fileId === file_id) : versions.sort((a, b) => (b.chosenAt ?? b.createdAt).localeCompare(a.chosenAt ?? a.createdAt))[0]) ?? null;
  if (!root || !source || !source.conversationId || !source.turnId) return c.json({ error: "That song isn't available any more. Ask for it again." }, 404) as never;
  const prepared = await prepareStemsJob(actor, source);
  if (!prepared.ok) return c.json({ error: prepared.line }, prepared.status) as never;
  let stemsJob: MusicJob;
  // The split is its own message in the chat ("Split into stems" and a card of its tracks): the chat lists one music card per turn, so reusing the song's turn would never show it.
  const turnId = source.temporary ? source.turnId : newConversationTurnId();
  try { stemsJob = await startMusicJob({ actor, conversationId: source.conversationId, turnId, temporary: source.temporary, task: prepared.task, request: prepared.request, body: prepared.body, parentFileId: source.fileId }); }
  catch (error) { return c.json({ error: plainMusicFailure(error instanceof StackMusicError ? error.code : "failed") }, 503) as never; }
  if (!source.temporary) logTurn(actor, "chat", "Split into stems", { reply: { text: "Splitting it into stems." }, source: "plugin", plugin_id: "edit_music", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: source.conversationId, turn_id: turnId });
  return c.json(await musicCardView(actor, stemsJob!), 200);
});
// TIER-STEMS-02b: split an audio file the person owns in their Library. Same age and surface gate as every music action; the split is its own chat, named for the file.
const stemsFromFileRoute = createRoute({ method: "post", path: "/stems/from-file", tags: ["Music"], summary: "Split an audio file in my Library into stems", middleware,
  request: { body: { content: { "application/json": { schema: z.object({ file_id: z.string().min(1).max(80), temporary: z.boolean().optional(), model: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional().describe("A split model id the Stack listed; left out, the Stack picks.") }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The card with stems coming." }, 413: { description: "The file is too big." }, 422: { description: "The file cannot be split." }, ...refusals, ...errorResponses({ 503: "Stem splitting is unavailable" }) } });
musicRoutes.openapi(stemsFromFileRoute, async (c) => {
  const actor = c.get("person"); const { file_id, temporary = false, model } = c.req.valid("json");
  const prepared = await prepareOwnedStemsJob(actor, file_id, model);
  if (!prepared.ok) return c.json({ error: prepared.line }, prepared.status) as never;
  const conversation = resolveOrCreateConversation(actor, "chat", undefined, { temporary });
  if (!conversation.ok) return c.json({ error: plainMusicFailure("stems_unavailable") }, 503) as never;
  const turnId = newConversationTurnId();
  let job: MusicJob;
  try { job = await startMusicJob({ actor, conversationId: conversation.value.id, turnId, temporary, task: "stems", request: prepared.request, body: prepared.body, parentFileId: file_id }); }
  catch (error) { return c.json({ error: plainMusicFailure(error instanceof StackMusicError ? error.code : "failed") }, 503) as never; }
  if (!temporary) logTurn(actor, "chat", `Split: ${prepared.name}`, { reply: { text: "Splitting it into stems." }, source: "plugin", plugin_id: "edit_music", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
  return c.json(await musicCardView(actor, job), 200);
});
const fromFileEditBody = z.object({ file_id: z.string().min(1).max(80), change: z.enum(["restyle", "instrumental", "parts", "stems", "voice_swap"]), voice: z.string().min(1).max(80).optional(), style: z.string().trim().min(3).max(600).optional(), lyrics: z.string().max(4000).optional().describe("Words to sing on a restyle; left out, the file's own stored words are used."), strength: z.number().finite().min(0.3).max(1).optional(), parts: z.object({ keep: z.array(z.string()).optional(), drop: z.array(z.string()).optional() }).optional() }).superRefine((value, ctx) => { if (value.change === "restyle" && !value.style) ctx.addIssue({ code: "custom", path: ["style"], message: "Add a style." }); if (value.change === "voice_swap" && !value.voice) ctx.addIssue({ code: "custom", path: ["voice"], message: "Choose a voice." }); });
const fromFileEditRoute = createRoute({ method: "post", path: "/from-file/edit", tags: ["Music"], summary: "Edit an audio file in my Library", middleware,
  request: { body: { content: { "application/json": { schema: fromFileEditBody } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The new song card." }, 413: { description: "The file is too big." }, 422: { description: "The edit cannot be made." }, ...refusals, ...errorResponses({ 503: "Music is unavailable" }) } });
musicRoutes.openapi(fromFileEditRoute, async c => {
  const actor = c.get("person"), args = c.req.valid("json");
  const source = await resolveSongSource(actor, args.file_id, "pending");
  if (!source?.fileId) return c.json({ error: "That file isn't available any more." }, 404) as never;
  const engine = await musicEngineStatus();
  if (!musicStatusReady(engine)) return c.json({ error: plainMusicFailure("not_installed") }, 503) as never;
  const prompt = args.style ?? "";
  const refusal = refuseMusicPrompt(prompt);
  if (refusal) return c.json({ error: MUSIC_REFUSAL_LINE[refusal] }, 403) as never;
  let timedLines = args.change === "restyle" && !args.lyrics?.trim() ? storedTimedLinesFor(actor, args.file_id) : [];
  if (args.change === "restyle" && !args.lyrics?.trim() && timedLines.length < 8) {
    await ensureStoredWords(actor, args.file_id);
    timedLines = storedTimedLinesFor(actor, args.file_id);
  }
  const restyleWords = args.change === "restyle" ? (args.lyrics?.trim() ? args.lyrics : timedLines.length >= 8 ? "" : storedLyricsFor(actor, args.file_id)) : "";
  if (restyleWords) { const bad = refuseMusicPrompt(restyleWords); if (bad) return c.json({ error: MUSIC_REFUSAL_LINE[bad] }, 403) as never; }
  const sharedPlan = prepareOwnedMusicEdit(source, { change: args.change, ...(args.style ? { style: args.style } : {}), ...(restyleWords ? { lyrics: restyleWords } : {}), ...(args.lyrics?.trim() ? { newSong: true } : {}), ...(timedLines.length >= 8 ? { timedLines } : {}), ...(args.strength !== undefined ? { strength: args.strength } : {}), ...(args.parts ? { parts: args.parts } : {}) }, engine!.limits);
  const plan = sharedPlan;
  if (!plan.ok) return c.json({ error: plan.line }, 422) as never;
  if (args.change === "restyle" && !args.lyrics?.trim() && timedLines.length < 8) plan.request.note = NO_WORDS_NOTE;
  const conversation = resolveOrCreateConversation(actor, "chat", undefined, {});
  if (!conversation.ok) return c.json({ error: plainMusicFailure("failed") }, 503) as never;
  const turnId = newConversationTurnId();
  if (args.change === "voice_swap") {
    const clip = readClonedVoiceClip(args.voice!);
    if (!clip) return c.json({ error: "That voice has no sample to sing with." }, 422) as never;
    const prepared = await prepareOwnedStemsJob(actor, args.file_id);
    if (!prepared.ok) return c.json({ error: prepared.line }, prepared.status) as never;
    let job: MusicJob;
    try { job = await startMusicJob({ actor, conversationId: conversation.value.id, turnId, temporary: false, task: "stems", request: { ...prepared.request, voiceSwap: { voiceId: args.voice! } }, body: prepared.body, parentFileId: null }); }
    catch (error) { return c.json({ error: plainMusicFailure(error instanceof StackMusicError ? error.code : "voice_swap") }, 503) as never; }
    logTurn(actor, "chat", "Edit an audio file", { reply: { text: "Changing your song." }, source: "plugin", plugin_id: "edit_music", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
    return c.json(await musicCardView(actor, job), 200);
  }
  if (args.change === "parts") {
    try {
      const result = await startOwnedMusicPartsJob({ actor, source, parts: args.parts, conversationId: conversation.value.id, turnId, temporary: false });
      if (!result.ok) return c.json({ error: result.line }, ("status" in result ? result.status : 422)) as never;
      logTurn(actor, "chat", "Edit an audio file", { reply: { text: "Changing your song." }, source: "plugin", plugin_id: "edit_music", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
      return c.json(await musicCardView(actor, result.job), 200);
    } catch (error) { return c.json({ error: plainMusicFailure(error instanceof StackMusicError ? error.code : "failed") }, 503) as never; }
  }
  let body: QueuedMusicBody = plan.body;
  if (args.change === "stems") {
    const prepared = await prepareOwnedStemsJob(actor, args.file_id);
    if (!prepared.ok) return c.json({ error: prepared.line }, prepared.status) as never;
    body = prepared.body;
  } else if (plan.task === "text2music" && args.change === "restyle") {
    body.origin = "owned_file";
  } else {
    const read = readMusicFile(actor, source, args.file_id);
    if (!read) return c.json({ error: "That file isn't available any more." }, 404) as never;
    body.source_ref = { fileId: args.file_id }; body.source_sha256 = read.sha256; body.origin = "owned_file";
  }
  let job: MusicJob;
  try { job = await startMusicJob({ actor, conversationId: conversation.value.id, turnId, temporary: false, task: plan.task, request: plan.request, body, parentFileId: args.change === "stems" ? args.file_id : null }); }
  catch (error) { return c.json({ error: plainMusicFailure(error instanceof StackMusicError ? error.code : "failed") }, 503) as never; }
  logTurn(actor, "chat", "Edit an audio file", { reply: { text: "Changing your song." }, source: "plugin", plugin_id: "edit_music", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conversation.value.id, turn_id: turnId });
  return c.json(await musicCardView(actor, job), 200);
});
// MUSIC-GEN-20c: "Lyrics look off" on a scanned Library track: line the words up with the file again, ignoring the stored words. It reads the track
// through the same Library and band gates as the lyrics themselves (no music-making gate: nothing is made), answers at once and works in the background.
const lyricsRealignRoute = createRoute({ method: "post", path: "/library/{id}/lyrics-realign", tags: ["Music"], summary: "Line up a Library track's lyrics with the file again", middleware: [requireAuth] as [typeof requireAuth], request: { params },
  responses: { 202: { content: { "application/json": { schema: z.object({ ok: z.literal(true), state: z.literal("queued") }) } }, description: "Lining the words up again; the lyrics improve in a moment." }, 422: { description: "These lyrics have no timing." }, 429: { description: "Asked again within a minute." }, ...errorResponses({ 401: "Not signed in", 404: "No such song" }) } });
musicRoutes.openapi(lyricsRealignRoute, (c) => {
  const actor = c.get("person"), source = findOwnedSong(actor, c.req.valid("param").id);
  if (source && lockedJob(actor, source)) return hiddenSong(c) as never;
  const { result } = requestRealign(actor, c.req.valid("param").id);
  return result.ok ? c.json({ ok: true as const, state: "queued" as const }, 202) : refuseWith(c, result) as never;
});
const cancelRoute = createRoute({ method: "delete", path: "/jobs/{id}", tags: ["Music"], summary: "Stop a song being made", middleware: ownSongViewMiddleware, request: { params },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The stopped card." }, ...refusals } });
musicRoutes.openapi(cancelRoute, async (c) => {
  const actor = c.get("person"), existing = getMusicJobFor(actor, c.req.valid("param").id);
  if (existing && lockedJob(actor, existing)) return hiddenSong(c) as never;
  const job = await cancelMusicJob(actor, c.req.valid("param").id);
  if (!job) return c.json({ error: "That song isn't available any more. Ask for it again." }, 404) as never;
  return c.json(await musicCardView(actor, job), 200);
});
// Delete a song (owner, 2026-11-02): the song, its versions and covers go to Trash together and come back from there until the keep window ends.
const deleteSongRoute = createRoute({ method: "post", path: "/jobs/{id}/delete", tags: ["Music"], summary: "Move a song and all its versions to Trash", middleware,
  request: { params },
  responses: { 200: { content: { "application/json": { schema: z.object({ deleted: z.number(), trash_until: z.string().nullable() }) } }, description: "How many versions moved to Trash." }, ...refusals } });
musicRoutes.openapi(deleteSongRoute, async (c) => {
  const actor = c.get("person"); const root = getMusicJobFor(actor, c.req.valid("param").id);
  if (!root) return c.json({ error: "That song isn't available any more. Ask for it again." }, 404) as never;
  if (lockedJob(actor, root)) return hiddenSong(c) as never;
  if (root.state === "queued" || root.state === "running") await cancelMusicJob(actor, root.id);
  let deleted = 0; let trashUntil: string | null = null;
  for (const version of musicVersions(actor, root)) {
    if (!version.fileId) continue;
    if (version.temporary) { dropMusicJob(version); deleted += 1; continue; }
    const result = trashFile(actor, version.fileId);
    if (result.ok) { deleted += 1; trashUntil = result.value.trash_until; }
  }
  // A song with no file (stopped or failed) has nothing for Trash to hold: remove its record, or it stays in the list after "Deleted".
  if (deleted === 0 && !root.fileId) { dropMusicJob(root); db.delete(musicJobs).where(and(eq(musicJobs.id, root.id), eq(musicJobs.personId, actor.id))).run(); }
  else if (deleted === 0 && !db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.id, root.fileId!), isNotNull(attachments.deletedAt))).get()) return c.json({ error: "That song could not be moved to Trash. Refresh the page and try again." }, 409) as never;
  return c.json({ deleted, trash_until: trashUntil }, 200);
});
const renameRoute = createRoute({ method: "post", path: "/jobs/{id}/rename", tags: ["Music"], summary: "Change a song's title without making a new version", middleware: viewMiddleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ title: z.string().trim().min(1).max(200) }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The card with the new title." }, ...refusals } });
musicRoutes.openapi(renameRoute, async (c) => {
  const actor = c.get("person"); const root = getMusicJobFor(actor, c.req.valid("param").id);
  if (root && lockedJob(actor, root)) return hiddenSong(c) as never;
  if (!root) return c.json({ error: "That song isn't here any more." }, 404) as never;
  renameMusicSong(actor, root, c.req.valid("json").title);
  return c.json(await musicCardView(actor, root), 200);
});
const useRoute = createRoute({ method: "post", path: "/jobs/{id}/use", tags: ["Music"], summary: "Use a version for the next edit", middleware: viewMiddleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ file_id: z.string().min(1).max(80) }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The selected version." }, ...refusals } });
musicRoutes.openapi(useRoute, async (c) => {
  const actor = c.get("person"); const root = getMusicJobFor(actor, c.req.valid("param").id);
  if (root && lockedJob(actor, root)) return hiddenSong(c) as never;
  if (!root || !useMusicVersion(actor, root, c.req.valid("json").file_id)) return c.json({ error: "That version isn't available any more. Choose another version." }, 404) as never;
  return c.json(await musicCardView(actor, root), 200);
});

// Make it full / Make it quick (owner, 2026-10-17): the same song made again at the other length, as a new version on the same card.
const lengthRoute = createRoute({ method: "post", path: "/jobs/{id}/length", tags: ["Music"], summary: "Make the shown song again as a quick or a full song", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ length: z.enum(["quick", "full"]), file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The card with the new version coming." }, 422: { description: "The requested edit cannot be made." }, ...refusals } });
musicRoutes.openapi(lengthRoute, async (c) => {
  const actor = c.get("person"); const { length, file_id } = c.req.valid("json");
  const source = getMusicJobFor(actor, c.req.valid("param").id); if (source && lockedJob(actor, source)) return c.json({ error: LOCKED_MUSIC_START_LINE, code: "locked", locked: true }, 423) as never;
  const result = await runSongEdit({ actor, jobId: c.req.valid("param").id, fileId: file_id, input: () => ({ change: length === "full" ? "make_full" : "make_quick" }) });
  return result.ok ? c.json(await musicCardView(actor, result.root), 200) : refuseWith(c, result) as never;
});
// Save to Music (MUSIC-GEN-09): every finished version of the song becomes a Music item under "Created by you" (the card already shows them; this is the explicit action). Saving twice returns the same items.
const saveSongRoute = createRoute({ method: "post", path: "/jobs/{id}/save", tags: ["Music"], summary: "Save the song's versions to Music", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ item_ids: z.array(z.string()) }) } }, description: "The saved Music items, one per version." }, ...refusals } });
musicRoutes.openapi(saveSongRoute, (c) => {
  const actor = c.get("person"); const { file_id } = c.req.valid("json");
  const root = getMusicJobFor(actor, c.req.valid("param").id);
  if (root && lockedJob(actor, root)) return c.json({ error: LOCKED_MUSIC_START_LINE, code: "locked", locked: true }, 423) as never;
  if (!root || root.request.sound || root.request.speech) return c.json({ error: "No finished song with that id." }, 404) as never;
  const versions = musicVersions(actor, root).filter((j) => j.state === "done" && !!j.fileId && j.task !== "stems" && !j.temporary && (!file_id || j.fileId === file_id));
  const ids = versions.map((j) => promoteMadeMusicFile(actor, j.fileId!)?.id).filter((id): id is string => !!id);
  return ids.length ? c.json({ item_ids: ids }, 200) : c.json({ error: "No finished song with that id." }, 404) as never;
});
// Re-render (R8): the same song made again from the recipe the Stack returned with it (same seed and length), as a new version on the same card.
const rerenderRoute = createRoute({ method: "post", path: "/jobs/{id}/rerender", tags: ["Music"], summary: "Make the shown version again from its saved recipe", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The card with the new version coming." }, 422: { description: "The song has no saved recipe." }, ...refusals } });
musicRoutes.openapi(rerenderRoute, async (c) => {
  const actor = c.get("person"); const { file_id } = c.req.valid("json");
  const root = getMusicJobFor(actor, c.req.valid("param").id); if (root && lockedJob(actor, root)) return c.json({ error: LOCKED_MUSIC_START_LINE, code: "locked", locked: true }, 423) as never;
  let from: MusicJob | null = null;
  const result = await runSongEdit({ actor, jobId: c.req.valid("param").id, fileId: file_id, input: (source) => { from = source; return { change: "remake" }; },
    extraChecks: (plan) => {
      const replay = (from as MusicJob | null)?.request.replay;
      if (!replay || replay.seed === null) return { status: 422, error: "This song has no saved recipe, so it cannot be made again exactly. Make a new version instead." };
      plan.request.seed = replay.seed; plan.body.seed = replay.seed;
      if (replay.duration_s) plan.request.seconds = Math.round(replay.duration_s);
      return null;
    } });
  return result.ok ? c.json(await musicCardView(actor, result.root), 200) : refuseWith(c, result) as never;
});
// Make it Boost / Make it Standard (TIER-HOME-03): the same song made again with the engine's Detailed or Quick maker, as a new version on the same card.
const qualityRoute = createRoute({ method: "post", path: "/jobs/{id}/quality", tags: ["Music"], summary: "Make the shown song again at Standard, Boost or Max", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({ tier: z.enum(["standard", "boost", "max"]), file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The card with the new version coming." }, 422: { description: "The requested edit cannot be made." }, ...refusals } });
musicRoutes.openapi(qualityRoute, async (c) => {
  const actor = c.get("person"); const { tier, file_id } = c.req.valid("json");
  const source = getMusicJobFor(actor, c.req.valid("param").id); if (source && lockedJob(actor, source)) return c.json({ error: LOCKED_MUSIC_START_LINE, code: "locked", locked: true }, 423) as never;
  const granted = authorizeTier({ person: actor, category: "music", requested: tier }).tier;
  const result = await runSongEdit({ actor, jobId: c.req.valid("param").id, fileId: file_id, input: () => ({ change: "remake" }),
    beforePlan: (engine) => tier === "boost" && (granted !== "boost" || !engine.quality.includes("detailed")) ? { status: 422, error: "A better maker is not available for this song. Make it again at Standard." } : null,
    extraChecks: (plan, engine) => {
      if (tier === "max" && (granted !== "max" || !musicMaxOffered(engine))) return { status: 422, error: "Max is not available for this song. Make it again at Boost or Standard." };
      if (tier === "max" && !musicMaxInstalled(engine)) return { status: 422, error: MUSIC_MAX_NOT_INSTALLED_LINE };
      plan.request.quality = musicQualityFor(engine, tier); plan.request.tier = musicTierOf(plan.request.quality); plan.body.quality = plan.request.quality;
      return null;
    } });
  return result.ok ? c.json(await musicCardView(actor, result.root), 200) : refuseWith(c, result) as never;
});
// MP-04: a Studio effect (gain, reverse, speed, pitch, remove silence, limit, echo, reverb, eq, denoise, compress) on the whole shown version or a range of it.
// ffmpeg runs in Home and the result is a NEW version on the same card; the earlier versions stay, so Undo is "use the version before" (the /use route).
const effectRoute = createRoute({ method: "post", path: "/jobs/{id}/effect", tags: ["Music"], summary: "Make a new version of the song with a sound effect", middleware,
  request: { params, body: { content: { "application/json": { schema: z.object({
    change: z.enum(EFFECT_CHANGES), amount: z.number().finite().optional(), preset: z.enum(EQ_PRESETS).optional(), bands: z.array(z.number().finite()).max(6).optional(),
    compressor: z.object({ threshold_db: z.number().finite().optional(), ratio: z.number().finite().optional(), attack_ms: z.number().finite().optional(), release_ms: z.number().finite().optional(), makeup_db: z.number().finite().optional() }).optional(),
    from_s: z.number().finite().optional(), to_s: z.number().finite().optional(), file_id: z.string().min(1).max(80).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: cardSchema } }, description: "The card with a new version coming." }, 422: { description: "The change is out of range." }, ...refusals, ...errorResponses({ 423: "The song is locked", 503: "No audio tool on this computer" }) } });
musicRoutes.openapi(effectRoute, async (c) => {
  const actor = c.get("person"); const root = getMusicJobFor(actor, c.req.valid("param").id); const { file_id, ...input } = c.req.valid("json");
  if (root && lockedJob(actor, root)) return c.json({ error: LOCKED_MUSIC_START_LINE, code: "locked", locked: true }, 423) as never;
  const all = root ? musicVersions(actor, root) : [];
  const versions = all.filter((j) => j.state === "done" && j.fileId && j.task !== "stems");
  const source = (file_id ? versions.find((j) => j.fileId === file_id) : [...versions].sort((a, b) => (b.chosenAt ?? b.createdAt).localeCompare(a.chosenAt ?? a.createdAt))[0]) ?? null;
  if (!root || !source || !source.conversationId || !source.turnId) return c.json({ error: "That song isn't available any more. Ask for it again." }, 404) as never;
  const family = new Set(all.map((j) => j.fileId).filter((id): id is string => !!id));
  if (jobsForConversation(actor, source.conversationId, source.temporary).some((j) => j.task === "effect" && (j.state === "queued" || j.state === "running") && !!j.parentFileId && family.has(j.parentFileId))) {
    return c.json({ error: "Another change to this song is still being made. Wait for it to finish, then try again." }, 409) as never;
  }
  const checked = checkEffect(input, source.durationS ?? source.request.seconds);
  if (!checked.ok) return c.json({ error: checked.line }, 422) as never;
  // Like the stem split, the change is its own message in the chat, so the new version's job has a turn to belong to.
  const turnId = source.temporary ? source.turnId : newConversationTurnId();
  try {
    const { job } = await startMusicEffectJob({ actor, source, spec: checked.spec, conversationId: source.conversationId, turnId, temporary: source.temporary });
    if (!source.temporary) logTurn(actor, "chat", "Change the sound of a song", { reply: { text: "Changing the sound." }, source: "plugin", plugin_id: "edit_music", routing: { tier: "tool", score: 1 }, safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: source.conversationId, turn_id: turnId });
    return c.json(await musicCardView(actor, root), 200);
  } catch (error) {
    const code = error instanceof StackMusicError ? error.code : "failed";
    if (code === "effect_unavailable") return c.json({ error: EFFECT_UNAVAILABLE_LINE, code }, 503) as never;
    if (code === "storage_full") return c.json({ error: plainMusicFailure(code), code }, 403) as never;
    if (code === "source_not_made_here") return c.json({ error: plainMusicFailure(code) }, 404) as never;
    return c.json({ error: plainMusicFailure("failed") }, 503) as never;
  }
});
// MP-04: download one version as wav or flac (m4a is the plain export above). Same owner index and Adult lock rule; the saved file is not changed.
const exportAsRoute = createRoute({ method: "get", path: "/files/{fileId}/as/{format}", tags: ["Music"], summary: "Download a song as wav or flac", middleware: viewMiddleware,
  request: { params: z.object({ fileId: z.string().min(1).max(80), format: z.enum(EXPORT_FORMATS) }) },
  responses: { 200: { content: { "audio/wav": { schema: z.string() } }, description: "Audio bytes." }, ...refusals, ...errorResponses({ 503: "No audio tool on this computer" }) } });
musicRoutes.openapi(exportAsRoute, async (c) => {
  const actor = c.get("person"); const { fileId, format } = c.req.valid("param");
  const job = findOwnedSong(actor, fileId);
  if (job && lockedJob(actor, job)) return hiddenSong(c) as never;
  const file = job ? readMusicFile(actor, job, fileId) : null;
  if (!file) return c.json({ error: "That song isn't available any more. Ask for it again." }, 404) as never;
  try {
    const bytes = await convertSong(file.bytes, format);
    if (job && lockedJob(actor, job)) return hiddenSong(c) as never;
    return new Response(bytes, { headers: { "content-type": EXPORT_MEDIA_TYPE[format], "content-length": String(bytes.length), "cache-control": "private, no-store", "x-content-type-options": "nosniff" } }) as never;
  } catch (error) {
    return error instanceof Error && error.message === "export_unavailable" ? c.json({ error: EXPORT_UNAVAILABLE_LINE }, 503) as never : c.json({ error: EXPORT_FAILED_LINE }, 503) as never;
  }
});
/** Audio seeking uses the one Range server (`serveBytes`); the slice is read from the file on demand. */
function audioResponse(file: MusicFileHandle, rangeHeader?: string, allowed: () => boolean = () => true): Response {
  return serveBytes({ size: file.size, slice: (start = 0, end = file.size) => allowed() ? file.read(start, end) as never : new Uint8Array() }, file.mediaType, rangeHeader);
}
const fileRoute = createRoute({ method: "get", path: "/jobs/{id}/files/{fileId}", tags: ["Music"], summary: "The owner's audio with Range support", middleware: ownSongViewMiddleware,
  request: { params: params.extend({ fileId: z.string().min(1).max(80) }) },
  responses: { 200: { content: { "audio/mp4": { schema: z.string() } }, description: "Audio bytes." }, 206: { description: "A Range slice." }, 416: { description: "Range outside the file." }, ...refusals } });
musicRoutes.openapi(fileRoute, (c) => {
  const actor = c.get("person"); const { id, fileId } = c.req.valid("param"); const root = getMusicJobFor(actor, id);
  if (root && lockedJob(actor, root)) return hiddenSong(c) as never;
  const version = root ? musicVersions(actor, root).find((j) => j.fileId === fileId) : null;
  const file = version ? openMusicFile(actor, version, fileId) : null;
  if (!file) return c.json({ error: "That song isn't available any more. Ask for it again." }, 404) as never;
  return audioResponse(file, c.req.header("Range"), () => !lockedJob(actor, root!)) as never;
});
musicRoutes.route("/", musicPeaksRoutes); // MP-10: GET /jobs/{id}/files/{fileId}/peaks
const exportRoute = createRoute({ method: "get", path: "/files/{fileId}", tags: ["Music"], summary: "Download a song, checking its chain for commercial export", middleware: viewMiddleware,
  request: { params: z.object({ fileId: z.string().min(1).max(80) }), query: z.object({ purpose: z.enum(["commercial", "personal"]).optional() }) },
  responses: { 200: { content: { "audio/mp4": { schema: z.string() } }, description: "Audio bytes." }, 206: { description: "A Range slice." }, ...refusals } });
musicRoutes.openapi(exportRoute, (c) => {
  const actor = c.get("person"); const { fileId } = c.req.valid("param");
  // Use the owner index, never a Library share or parent access. Temporary songs remain scoped to their owner too.
  const job = findOwnedSong(actor, fileId);
  if (job && lockedJob(actor, job)) return hiddenSong(c) as never;
  const file = job ? openMusicFile(actor, job, fileId) : null;
  if (!file) return c.json({ error: "That song isn't available any more. Ask for it again." }, 404) as never;
  if (c.req.valid("query").purpose === "commercial" && commercialUseOf(fileId) !== "cleared") return c.json({ error: COMMERCIAL_REFUSAL_LINE }, 409) as never;
  return audioResponse(file, c.req.header("Range"), () => !lockedJob(actor, job!)) as never;
});
function findOwnedSong(actor: PersonRow, fileId: string): MusicJob | null {
  pruneMusicJobs();
  const temp = [...memory.values()].find((j) => j.personId === actor.id && j.fileId === fileId);
  if (temp) return temp;
  const row = db.select({ id: musicJobs.id }).from(musicJobs).where(and(eq(musicJobs.personId, actor.id), eq(musicJobs.fileId, fileId))).get();
  return row ? getMusicJobFor(actor, row.id) : null;
}

// MUSIC-ID-01 (docs/design/music-identify-2026-11-13.md): "what song is this?" for every surface. The clip is read in memory, never stored.
const identifyOutcomeSchema = z.object({
  status: z.enum(["matched", "no_match", "needs_confirm", "not_ready", "failed", "rate_limited"]),
  result: z.object({ title: z.string(), artist: z.string(), album: z.string().nullable(), year: z.number().nullable(), musicbrainz_recording_id: z.string().nullable(), musicbrainz_artist_id: z.string().nullable(), musicbrainz_release_group_id: z.string().nullable(), score: z.number(), source: z.enum(["library", "shazam", "acoustid", "home"]) }).optional(),
  reason: z.string().optional().describe("Why nothing was named: for not_ready the readiness state, for failed the cause."),
  line: z.string().optional().describe("For not_ready: the one sentence that says where to act."),
  retry_after_s: z.number().optional().describe("For rate_limited: seconds until another clip is taken."),
});
const IDENTIFY_REFUSAL_LINE = `That clip is too long or too big. Send up to ${MAX_CLIP_SECONDS} seconds and ${MAX_CLIP_BYTES / 1024 / 1024} MB.`;
const identifyRoute = createRoute({ method: "post", path: "/identify", tags: ["Music"], summary: "Name the song in a short clip",
  description: "Body: the clip bytes. Send `?kind=pcm16&rate=16000` for raw 16-bit mono PCM, otherwise any audio container ffmpeg reads. Up to 20 seconds and 2 MB. The clip is never stored; only its fingerprint can leave the home, and only when Name songs online allows it. Add `confirmed=1` after the person said yes to an Ask each time question.",
  middleware: [requireAuth, viewGate, bodyLimit({ maxSize: MAX_CLIP_BYTES, onError: (c) => c.json({ error: IDENTIFY_REFUSAL_LINE }, 413, NO_STORE) })] as const,
  request: { query: z.object({ kind: z.enum(["pcm16", "container"]).optional(), rate: z.coerce.number().int().min(4000).max(48000).optional(), confirmed: z.enum(["0", "1"]).optional(), request: z.string().optional() }),
    body: { required: true, content: { "application/octet-stream": { schema: z.string().openapi({ format: "binary" }) } } } },
  responses: { 200: { content: { "application/json": { schema: identifyOutcomeSchema } }, description: "A typed result: matched, no_match, needs_confirm, not_ready, failed or rate_limited." }, 413: { description: "The clip is over 20 seconds or 2 MB." }, ...errorResponses({ 400: "No clip or a bad query", 401: "Not signed in", 403: "Not available" }) } });
const identifyView = (outcome: IdentifyOutcome) => outcome.status === "matched" ? { status: outcome.status, result: outcome.result }
  : outcome.status === "not_ready" ? { status: outcome.status, reason: outcome.reason, line: outcome.line }
  : outcome.status === "failed" ? { status: outcome.status, reason: outcome.reason }
  : outcome.status === "rate_limited" ? { status: outcome.status, retry_after_s: outcome.retry_after_s } : { status: outcome.status };
musicRoutes.openapi(identifyRoute, async (c) => {
  const startedAt = Date.now();
  const query = c.req.valid("query");
  const deviceId = c.get("deviceId") ?? null;
  const source = deviceId ? "robot" as const : "person" as const;
  const finish = (status: string, reason: string | null, clipSeconds: number | null, extra: { matchSource?: "library" | "shazam" | "acoustid" | "home" } = {}) => {
    const at = Date.now();
    recordIdentifyOutcome({ at, deviceId, status: status as IdentifyOutcome["status"] | "bad_input", reason, seconds: clipSeconds, source, ...extra });
    console.info(`[music-identify] source=${source} status=${status} reason=${reason ?? "-"} clip_s=${clipSeconds ?? "-"} ms=${at - startedAt}${extra.matchSource ? ` provider=${extra.matchSource}` : ""}`);
  };
  if (query.kind === "pcm16" && query.rate === undefined) { finish("bad_input", "missing_rate", null); return c.json({ error: "Add rate=<samples per second> for a pcm16 clip." }, 400, NO_STORE) as never; }
  const declared = Number(c.req.header("content-length"));
  if (Number.isFinite(declared) && declared > MAX_CLIP_BYTES) { finish("failed", "too_big", null); return c.json({ error: IDENTIFY_REFUSAL_LINE }, 413, NO_STORE) as never; }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.byteLength === 0) { finish("bad_input", "empty_clip", null); return c.json({ error: "Send the clip bytes in the request body." }, 400, NO_STORE) as never; }
  if (bytes.byteLength > MAX_CLIP_BYTES) { finish("failed", "too_big", null); return c.json({ error: IDENTIFY_REFUSAL_LINE }, 413, NO_STORE) as never; }
  const kind = query.kind === "pcm16" ? { kind: "pcm16" as const, rate: query.rate! } : { kind: "container" as const };
  const clipSeconds = kind.kind === "pcm16" ? bytes.byteLength / 2 / kind.rate : null;
  if (clipSeconds !== null && clipSeconds > MAX_CLIP_SECONDS) { finish("failed", "too_long", clipSeconds); return c.json({ error: IDENTIFY_REFUSAL_LINE }, 413, NO_STORE) as never; }
  const requestId = typeof query.request === "string" && /^[A-Za-z0-9]{1,64}$/.test(query.request) ? query.request : undefined;
  // A clip Home asked for to hear a screen's dialogue: it is not a song question, so it is neither rate counted nor identified.
  if (deviceId && requestId && takeDialogueClip(deviceId, requestId, { bytes, pcmRate: query.kind === "pcm16" ? query.rate! : null })) return c.json({ status: "no_match" as const }, 200, NO_STORE) as never;
  // One clip a minute for each device (memory only). A person on the web with no device id is counted as themselves.
  const gateKey = deviceId || `person:${c.get("person").id}`;
  const gate = deviceGate(gateKey);
  if (!gate.ok) {
    const limited = { status: "rate_limited" as const, retry_after_s: gate.retry_after_s };
    finish(limited.status, null, clipSeconds);
    if (deviceId && requestId) resolveListen(deviceId, requestId, limited);
    return c.json(limited, 200, NO_STORE) as never;
  }
  let heardNoted = false;
  let earlyCandidates: Parameters<typeof addHeardCandidates>[1] | null = null;
  const outcome = await identifySong({ bytes, kind }, { confirmed: query.confirmed === "1", onCandidates: (candidates) => {
    if (!deviceId) return;
    if (heardNoted) addHeardCandidates(deviceId, candidates); else earlyCandidates = candidates;
  } });
  const resultSeconds = clipSeconds;
  finish(outcome.status, "reason" in outcome ? outcome.reason : null, resultSeconds, outcome.status === "matched" ? { matchSource: outcome.result.source } : {});
  if (deviceId) {
    if (outcome.status === "matched") {
      noteHeardSong(deviceId, { title: outcome.result.title, artist: outcome.result.artist || undefined, album: outcome.result.album || undefined, year: outcome.result.year ?? undefined, source: outcome.result.source, score: outcome.result.score, at: Date.now() });
      heardNoted = true;
      if (earlyCandidates) addHeardCandidates(deviceId, earlyCandidates);
    }
    if (requestId) resolveListen(deviceId, requestId, outcome);
  }
  if (outcome.status === "failed" && (outcome.reason === "too_long" || outcome.reason === "too_big")) return c.json({ error: IDENTIFY_REFUSAL_LINE }, 413, NO_STORE) as never;
  return c.json(identifyView(outcome), 200, NO_STORE) as never;
});

// MUSIC-CREATE-PREVIEW: the Create page shows the written song before anything is made. `draft` writes the sheet and stops (no job, no
// conversation); `plan` only measures words against the song's length. Neither starts a job; `/songs` still does that, on Make.
const SURPRISE_THEMES = [
  "a cheerful song about a rainy-day adventure with the family", "a gentle lullaby about the moon and the sleepy sea", "an upbeat song about making pancakes on a weekend morning",
  "a warm song about a long road trip with the windows down", "a playful song about a dog who thinks he is an astronaut", "a hopeful song about the first day of spring",
  "a cozy song about a snowed-in afternoon with hot chocolate", "a proud song about learning to ride a bike", "a dreamy song about stars over the backyard", "a lively song about a summer street party",
] as const;
const surpriseIdea = (seed: string): string => { let hash = 0; for (const ch of seed) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0; return SURPRISE_THEMES[hash % SURPRISE_THEMES.length]!; };
export const DRAFT_FAILED_LINE = "Home could not write that. Try again or write your own.";
const DEFAULT_LIMITS = { min_seconds: 10, max_seconds: 240 } as const;
const languageField = z.string().max(20).regex(/^([a-z]{2,3}(-[A-Za-z]{2,4})?|unknown)$/).optional();
const sungCount = (lyrics: string): number => lyrics.split(/\r?\n/).filter((row) => row.trim() && !/^\[[^\]]+\]$/.test(row.trim())).length;
/** What `/songs` would send for these words: the same sizing, on a scratch request that is never stored. */
function planWords(lyrics: string, instrumental: boolean, length: SongLength, asked: number | undefined, limits: { min_seconds: number; max_seconds: number }) {
  const request: MusicRequest = { description: "", instrumental, seconds: 0, length };
  const whole = instrumental ? undefined : lyrics.trim() || undefined;
  request.seconds = songSecondsFor(length, asked, whole, limits.max_seconds);
  sizeSong(request, whole, limits, asked);
  const cutLines = whole ? Math.max(0, sungCount(whole) - sungCount(request.lyrics ?? "")) : 0;
  return { seconds: request.seconds, max_seconds: limits.max_seconds, cut_lines: cutLines, cut: cutLines > 0 || !!request.cut };
}
const draftBody = z.object({
  idea: z.string().trim().max(1200).optional().describe("What the song is about. May be empty only with a theme_seed."),
  language: languageField, length: z.enum(["quick", "full"]).optional(), theme_seed: z.string().trim().min(1).max(40).optional().describe("Picks one of Home's own song ideas when idea is empty (Surprise me)."),
  tags: z.array(z.string().trim().min(1).max(60)).max(12).optional().describe("Style tags the person already chose."), instrumental: z.boolean().optional(),
});
const draftSchema = z.object({ title: z.string(), caption: z.string(), lyrics: z.string(), instrumental: z.boolean(), language: z.string(), bpm: z.number().nullable(), key: z.string().nullable(), seconds: z.number(), cut: z.boolean() });
const draftRoute = createRoute({ method: "post", path: "/songs/draft", tags: ["Music"], summary: "Write a song's title, words, style, tempo and key without making it", middleware,
  request: { body: { content: { "application/json": { schema: draftBody } } } },
  responses: { 200: { content: { "application/json": { schema: draftSchema } }, description: "The written song sheet. No song is started." }, 422: { description: "Nothing to write from, or the writer failed." }, ...refusals, ...errorResponses({ 503: "No music model is installed or the computer cannot make songs now" }) } });
musicRoutes.openapi(draftRoute, async (c) => {
  const actor = c.get("person"), body = c.req.valid("json");
  const engine = await musicEngineStatus();
  if (!musicStatusReady(engine)) return c.json({ error: plainMusicFailure("not_installed") }, 503) as never;
  const given = body.idea?.trim() ?? "";
  if (!given && !body.theme_seed) return c.json({ error: "Say what the song is about first, or press Surprise me." }, 422) as never;
  if (given && given.length < 3) return c.json({ error: "Say a little more about the song, at least a few letters." }, 422) as never;
  const idea = given || surpriseIdea(body.theme_seed!);
  const tags = (body.tags ?? []).filter((tag) => tag.trim());
  const description = tags.length ? `${idea} Style: ${tags.join(", ")}.`.slice(0, 1200) : idea;
  const refusal = musicRefusalFor(musicRouteAudience(actor), { description, language: body.language });
  if (refusal) return c.json({ error: refusal.line }, 403) as never;
  const length: SongLength = body.length ?? householdSongLength();
  const written = await writeSong({ idea: description, seconds: length === "quick" ? 45 : 180, language: body.language, instrumental: body.instrumental, allowReferences: mediaBandOf(actor) === "adult" });
  if (!written.ok) return written.code === "refused" ? c.json({ error: written.line }, 403) as never : c.json({ error: DRAFT_FAILED_LINE }, 422) as never;
  const song = written.song;
  const after = musicRefusalFor(musicRouteAudience(actor), { description: song.caption, lyrics: song.lyrics, title: song.title, key: song.key, language: song.language });
  if (after) return c.json({ error: after.line }, 403) as never;
  const sized = planWords(song.lyrics, song.instrumental, length, undefined, engine!.limits);
  return c.json({ title: song.title, caption: song.caption, lyrics: song.lyrics, instrumental: song.instrumental, language: song.language, bpm: song.bpm ?? null, key: song.key ?? null, seconds: sized.seconds, cut: sized.cut }, 200);
});
const planBody = z.object({ lyrics: z.string().max(4000), instrumental: z.boolean().optional(), length: z.enum(["quick", "full"]).optional(), seconds: z.number().finite().min(10).max(1200).optional() });
const planRoute = createRoute({ method: "post", path: "/songs/plan", tags: ["Music"], summary: "How long a song these words make, and whether any lines would be cut", middleware,
  request: { body: { content: { "application/json": { schema: planBody } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ seconds: z.number(), max_seconds: z.number(), cut_lines: z.number().int(), cut: z.boolean() }) } }, description: "The song's length and the lines cut." }, ...refusals } });
musicRoutes.openapi(planRoute, async (c) => {
  const body = c.req.valid("json");
  const engine = await musicEngineStatus();
  return c.json(planWords(body.lyrics, !!body.instrumental, body.length ?? householdSongLength(), body.seconds, engine?.limits ?? DEFAULT_LIMITS), 200);
});
