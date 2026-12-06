// MUSIC-GEN-03: Stack section 12. Words and source bytes travel only in bodies, never in logs or errors.
import type { MusicRequest } from "./types";
import { getStackUrl } from "@/lib/stackEngine";
import { createStackHttp } from "@/lib/stack/http";
import type { StackJobsCatalogRead } from "@/lib/stack/jobsCatalogShape";
export type MusicState = "queued" | "running" | "done" | "failed" | "cancelled";
export interface StackSong { url?: string; duration_s: number; seed: number; lrc?: string; /** Local transcription returned with a finished song; consumed once by the quality gate. */ transcript?: string; /** The numbers that made this song, so the same song can be made again (re-render). */ replay?: { task: string; seed: number | null; engine: "base" | "words"; model: string; duration_s: number | null; steps: number | null }; bpm?: number; key?: string; model?: string; /** YUE2-STACK-01: the pinned revision and licence of that model, as the Stack declares them. */ revision?: string; licence?: string }
/** What the Stack lists for a finished split: each stem by name, fetched at its url; every stem is as long as the song. */
export interface StackStem { url: string; stem: "vocals" | "drums" | "bass" | "other" }
export interface StackVoiceConvertData { url: string; content_type: "audio/mp4"; bytes: number; sha256: string }
export interface StackVoiceConvertJob { state: MusicState; stage?: string | null; stage_label?: string | null; progress_fraction?: number | null; eta_seconds?: number | null; position?: number | null; code?: string | null; data?: StackVoiceConvertData | null }
export interface StackMusicStatus {
  available: boolean; state: string; limits: { min_seconds: number; max_seconds: number };
  quality: string[]; default_quality?: "quick" | "detailed" | "max"; install?: unknown;
  /** MUSIC-MAX-01: the Max maker. The Stack lists `max` in `quality` as soon as it offers it; without its parts installed it runs the song as Boost. Stays until the make door picks a song's part by level (docs/dev/modelpack-gaps.md). */
  max_model?: { id: string; installed: boolean; models?: unknown[]; remaining_bytes?: number | null } | null;
  /** Whether the Stack can check a finished song's sung words locally (its whisper model and library are ready). */
  transcribe?: { available: boolean; /** True on a Stack that also transcribes an instrumental when asked (transcribe_instrumental); an older one answers it unheard. */ instrumental?: boolean };
}
export interface MusicBody {
  task: "text2music" | "cover" | "repaint" | "extend" | "edit";
  caption: string; lyrics?: string; instrumental?: boolean; duration_s: number;
  transcribe?: boolean;
  /** A minor's song: the Stack also runs its speech model on an instrumental, so any word heard in a song that should have none withholds it. */ transcribe_instrumental?: boolean;
  /** Written into the file as its title tag, so a download carries the song's name (the Stack allows 200 characters). */ title?: string;
  bpm?: number; key?: string; language?: string; seed?: number; quality?: "quick" | "detailed" | "max";
  /** TIER-HOME-04: the level the song runs at, from the slot (`slotBodyFor` in lib/music/jobs.ts); left out at Standard. */ tier?: "boost" | "max";
  /** Optional reference audio the Stack may steer the song by (additive; Home sends it only when a feature sets it). */ reference_audio?: { source: string; sha256: string; role: string };
  source?: string; source_sha256?: string; from_s?: number; to_s?: number; add_s?: number; at?: "start" | "end";
  strength?: number; edit?: { op: "trim" | "fade" | "loudness"; from_s?: number; to_s?: number; seconds?: number; where?: "in" | "out" | "both"; lufs?: number };
  /** Stems only: an audio file the person owns, which the Stack may split and nothing else. */ origin?: "owned_file"; /** Stems only: an opaque split-model id the Stack listed; Home never interprets it. */ stem_model?: string;
  timeout_ms: number;
}
export function musicBody(request: MusicRequest, task: MusicBody["task"]): Omit<MusicBody, "timeout_ms"> {
  return { task, caption: request.description, lyrics: request.lyrics, instrumental: request.instrumental, duration_s: request.seconds,
    ...(task === "text2music" && !request.sound && (request.minor || (!request.instrumental && !!request.lyrics?.trim() && request.lyrics.trim() !== "[Instrumental]")) ? { transcribe: true } : {}),
    ...(task === "text2music" && !request.sound && request.minor ? { transcribe_instrumental: true } : {}),
    ...(!request.sound && request.title?.trim() ? { title: request.title.trim().slice(0, 200) } : {}),
    bpm: request.bpm, key: request.key, language: request.language, quality: request.quality ?? "quick", seed: request.seed,
    from_s: request.from_s, to_s: request.to_s, add_s: request.add_s, at: request.at, strength: request.strength, edit: request.edit };
}

export interface StackMusicJob {
  state: MusicState; stage?: string | null; stage_label?: string | null; progress_fraction?: number | null;
  eta_seconds?: number | null; position?: number | null; code?: string | null; data?: StackSong[];
}
export class StackMusicError extends Error {
  constructor(readonly status: number, readonly code: string) { super("The song could not be made. Try again."); this.name = "StackMusicError"; }
}
const stack = createStackHttp({
  makeError: (status, code) => new StackMusicError(status, code),
  noStackMessage: "", unreachableMessage: "", // the error carries one sentence of its own
});
export function musicStackConfigured(): boolean { return stack.hasTestFetch() || !!getStackUrl(); }
export const __setMusicFetchForTests = stack.__setFetchForTests;
function request(path: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<Response> { return stack.request(path, { ...init, timeoutMs }); }
async function checked(res: Response): Promise<Response> {
  if (res.ok) return res;
  return stack.failure(res, { fallback: "" }); // no raw error text: the code alone
}
export async function submitMusic(body: MusicBody): Promise<{ job: string; done: StackSong[] | null }> {
  const res = await checked(await request("/v1/audio/music", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, 60_000));
  const parsed = await res.json() as { job?: string; data?: StackSong[] };
  if (!parsed.job) throw new StackMusicError(502, "bad_reply");
  return { job: parsed.job, done: res.status === 200 && parsed.data?.length ? parsed.data : null };
}
export async function getMusicJob(job: string): Promise<StackMusicJob> {
  return await (await checked(await request(`/v1/audio/music/${encodeURIComponent(job)}`))).json() as StackMusicJob;
}
export async function fetchSong(job: string): Promise<Uint8Array> {
  return new Uint8Array(await (await checked(await request(`/v1/audio/music/${encodeURIComponent(job)}/file`, {}, 120_000))).arrayBuffer());
}
export async function cancelOrDeleteMusic(job: string): Promise<void> {
  try { await (await request(`/v1/audio/music/${encodeURIComponent(job)}`, { method: "DELETE" })).arrayBuffer(); } catch { /* Stack expires its own copy */ }
}
export async function musicStatus(): Promise<StackMusicStatus | null> {
  // The Stack answers `{ music: {...} }`, the same envelope as `GET /stack/v1/video` (Stack routes/music.ts); a flat body is
  // accepted too. MUSIC-GEN-06: reading it flat left every real Stack looking "not ready", so the tool was never offered.
  try {
    const body = await (await checked(await request("/stack/v1/music", {}, 5_000))).json() as { music?: StackMusicStatus } & Partial<StackMusicStatus>;
    return body.music ?? (typeof body.available === "boolean" ? body as StackMusicStatus : null);
  } catch { return null; }
}
/** MP-07: the Stack's sound-effects role (`POST /v1/audio/sound`, `GET /stack/v1/sound`). Sounds share the music queue; the Stack returns the finished m4a already tail-trimmed and set to -16 LUFS. */
export interface StackSoundStatus {
  state: string; available: boolean; code?: string | null; reason?: string | null; tier?: string;
  model: { id: string; installed: boolean; licence: string; licence_accepted_at: string | null };
  limits: { min_seconds: number; max_seconds: number; default_seconds?: number; min_steps?: number; max_steps?: number; default_steps?: number; max_prompt_chars?: number; queue_max?: number; target_lufs?: number; loop: boolean };
  install?: { component: string; models?: unknown[]; remaining_bytes: number };
}
export interface SoundBody { prompt: string; seconds: number; seed?: number; steps?: number; timeout_ms: number }
export interface StackSoundEntry { url?: string; duration_s: number; seed: number; model?: string; licence?: string }
export async function soundStatus(): Promise<StackSoundStatus | null> {
  try {
    const body = await (await checked(await request("/stack/v1/sound", {}, 5_000))).json() as { sound?: StackSoundStatus };
    return body.sound && typeof body.sound.available === "boolean" && body.sound.limits ? body.sound : null;
  } catch { return null; }
}
export async function submitSound(body: SoundBody): Promise<{ job: string; done: StackSong[] | null }> {
  const res = await checked(await request("/v1/audio/sound", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, 60_000));
  const parsed = await res.json() as { job?: string; data?: StackSoundEntry[] };
  if (!parsed.job) throw new StackMusicError(502, "bad_reply");
  return { job: parsed.job, done: res.status === 200 && parsed.data?.length ? parsed.data : null };
}
export async function getSoundJob(job: string): Promise<StackMusicJob> {
  return await (await checked(await request(`/v1/audio/sound/${encodeURIComponent(job)}`))).json() as StackMusicJob;
}
export async function fetchSound(job: string): Promise<Uint8Array> {
  return new Uint8Array(await (await checked(await request(`/v1/audio/sound/${encodeURIComponent(job)}/file`, {}, 120_000))).arrayBuffer());
}
export async function cancelOrDeleteSound(job: string): Promise<void> {
  try { await (await request(`/v1/audio/sound/${encodeURIComponent(job)}`, { method: "DELETE" })).arrayBuffer(); } catch { /* Stack expires its own copy */ }
}
/** The four parts a split can hand back; the Stack keeps the ones asked for. They are Home's own names for a song's tracks, not a model's. */
export const STEM_NAMES = ["vocals", "drums", "bass", "other"] as const;
/**
 * Whether the Stack can split a song now, read from the jobs catalog (`GET /stack/v1/jobs/catalog`): the `stems` job's `available`. The music
 * features run only for an adult (`musicViewDenial`), so their callers ask the adult catalog. A caller with no person asks the minor's: that list is
 * the narrower one, so a yes there holds for anyone. A catalog that does not answer reads as not available.
 */
export async function stemsAvailable(audience: "adult" | "minor"): Promise<boolean> {
  try {
    const body = await (await checked(await request(`/stack/v1/jobs/catalog?audience=${audience}`, {}, 5_000))).json() as StackJobsCatalogRead;
    return body.jobs?.find((entry) => entry.job === "stems")?.available === true;
  } catch { return false; }
}
/** The plain one-line answers of the generic make door that mean "no part can do this now". */
const MAKE_UNAVAILABLE = new Set(["not_available", "not_on_this_model"]);
/**
 * Starts a split. A song made here goes to the Stack's generic `stems` job (`POST /stack/v1/jobs/make`): the song travels as a data URL, the Stack
 * picks the part and fills in its own settings, and the job id it hands back is the one `getStemsJob` polls. A person's own audio file (`origin:
 * "owned_file"`) is split on the stems route itself, because the generic job takes only songs made here (docs/dev/modelpack-gaps.md); no part is named
 * either way.
 */
export async function submitStems(source: string, source_sha256: string, origin?: "owned_file", model?: string): Promise<string> {
  if (origin === "owned_file") {
    const res = await checked(await request("/v1/audio/stems", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source, source_sha256, origin, ...(model ? { model } : {}) }) }, 60_000));
    const parsed = await res.json() as { job?: string };
    if (!parsed.job) throw new StackMusicError(502, "bad_reply");
    return parsed.job;
  }
  const res = await request("/stack/v1/jobs/make", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ job: "stems", audience: "adult", song: `data:audio/mp4;base64,${source}`, stems: [...STEM_NAMES] }) }, 60_000);
  if (res.status === 409) {
    const code = (await res.json().catch(() => null) as { code?: unknown } | null)?.code;
    throw new StackMusicError(503, typeof code === "string" && MAKE_UNAVAILABLE.has(code) ? "stems_unavailable" : typeof code === "string" ? code : "http_409");
  }
  const parsed = await (await checked(res)).json() as { id?: string };
  if (!parsed.id) throw new StackMusicError(502, "bad_reply");
  return parsed.id;
}
export async function getStemsJob(job: string): Promise<StackMusicJob> {
  return await (await checked(await request(`/v1/audio/stems/${encodeURIComponent(job)}`))).json() as StackMusicJob;
}
export async function deleteStemsJob(job: string): Promise<void> {
  try { await (await request(`/v1/audio/stems/${encodeURIComponent(job)}`, { method: "DELETE" })).arrayBuffer(); } catch { /* Stack retention is the fallback */ }
}
/** Removes room echo and noise from a speech WAV with the Stack's speech enhancer. Null when the model is not installed or the call fails. */
export async function enhanceSpeech(wav: Uint8Array): Promise<Uint8Array | null> {
  try {
    const res = await request("/v1/audio/enhance", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav as unknown as RequestInit["body"] }, 120_000);
    if (res.status !== 200) { await res.arrayBuffer().catch(() => null); return null; }
    return new Uint8Array(await res.arrayBuffer());
  } catch { return null; }
}
export async function fetchStem(url: string): Promise<Uint8Array> {
  const base = stack.baseUrl();
  let parsed: URL;
  try { parsed = new URL(url, base); } catch { throw new StackMusicError(502, "bad_reply"); }
  if (parsed.origin !== new URL(base).origin) throw new StackMusicError(502, "bad_reply");
  const path = `${parsed.pathname}${parsed.search}`;
  return new Uint8Array(await (await checked(await request(path, {}, 120_000))).arrayBuffer());
}

export async function submitVoiceConvert(source: string, reference: string): Promise<{ job: string; done: StackVoiceConvertData | null }> {
  const res = await checked(await request("/v1/audio/voice-convert", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source, reference, pitch_shift: 0, auto_shift: false, timeout_ms: 1 }) }, 60_000));
  const parsed = await res.json() as { job?: string; data?: StackVoiceConvertData | null };
  if (!parsed.job) throw new StackMusicError(502, "bad_reply");
  return { job: parsed.job, done: res.status === 200 ? parsed.data ?? null : null };
}
export async function getVoiceConvertJob(job: string): Promise<StackVoiceConvertJob> {
  return await (await checked(await request(`/v1/audio/voice-convert/${encodeURIComponent(job)}`))).json() as StackVoiceConvertJob;
}
export async function deleteVoiceConvertJob(job: string): Promise<void> {
  try { await (await request(`/v1/audio/voice-convert/${encodeURIComponent(job)}`, { method: "DELETE" })).arrayBuffer(); } catch { /* Stack retention is the fallback */ }
}
export async function fetchConverted(url: string): Promise<Uint8Array> { return fetchStem(url); }

/** MUSIC-GEN-20b: per-word lyric timing (`POST /v1/audio/align`). Lyrics and source bytes travel only in bodies; errors carry a code and counts, never words. */
export interface StackAlignWord { t: number; end: number; text: string }
export interface StackAlignData { words: StackAlignWord[]; aligned_words: number; total_words: number; line_starts: number[] }
export interface StackAlignJob { state: MusicState; code?: string | null; data?: StackAlignData | null }
export interface StackBeatsData { tempo_bpm: number; meter: 3 | 4; beats: number[]; downbeats: number[]; sections: Array<{ start_s: number; end_s: number; label: string }>; confidence: number; downbeat_confidence: number; duration_s: number; engine: "librosa" }
export interface StackBeatsJob { state: MusicState; code?: string | null; data?: StackBeatsData | null }
export interface StackBeatsStatus { available: boolean; state: string; ready?: boolean; installed?: boolean }
const beatCache = new Map<string, StackBeatsData>();
function beatsData(value: unknown): StackBeatsData | null {
  if (!value || typeof value !== "object") return null;
  const d = value as Partial<StackBeatsData>;
  const sorted = (a: unknown): a is number[] => Array.isArray(a) && a.every(Number.isFinite) && a.every((v, i) => i === 0 || v >= (a[i - 1] as number));
  if (!Number.isFinite(d.tempo_bpm) || !(d.meter === 3 || d.meter === 4) || !sorted(d.beats) || !sorted(d.downbeats) || !Array.isArray(d.sections) || !d.sections.every((s) => Number.isFinite(s.start_s) && Number.isFinite(s.end_s) && s.end_s > s.start_s && typeof s.label === "string") || !Number.isFinite(d.confidence) || !Number.isFinite(d.downbeat_confidence) || !Number.isFinite(d.duration_s) || d.engine !== "librosa") return null;
  return d as StackBeatsData;
}
export async function submitBeats(source: string, source_sha256: string, origin: "made_here" | "owned_file" = "made_here", waitMs = 1): Promise<{ job: string; done: StackBeatsData | null }> {
  const res = await checked(await request("/v1/audio/beats", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source, source_sha256, origin, timeout_ms: waitMs }) }, 120_000));
  const parsed = await res.json() as { job?: string; data?: unknown };
  if (!parsed.job) throw new StackMusicError(502, "bad_reply");
  const data = res.status === 200 ? beatsData(parsed.data) : null;
  if (res.status === 200 && !data) throw new StackMusicError(502, "bad_reply");
  return { job: parsed.job, done: data };
}
export async function getBeatsJob(job: string): Promise<StackBeatsJob> {
  const b = await (await checked(await request(`/v1/audio/beats/${encodeURIComponent(job)}`))).json() as { state?: string; code?: string | null; data?: unknown };
  const data = b.data == null ? null : beatsData(b.data);
  if (b.data != null && !data) throw new StackMusicError(502, "bad_reply");
  return { state: (b.state ?? "failed") as MusicState, code: b.code ?? null, data };
}
export async function deleteBeats(job: string): Promise<void> { try { await (await request(`/v1/audio/beats/${encodeURIComponent(job)}`, { method: "DELETE" })).arrayBuffer(); } catch { /* Stack retention is the fallback */ } }
export async function analyzeBeats(source: string, sha: string, opts: { pollMs?: number; maxMs?: number; signal?: AbortSignal; origin?: "made_here" | "owned_file" } = {}): Promise<StackBeatsData | null> {
  const hit = beatCache.get(sha); if (hit) { beatCache.delete(sha); beatCache.set(sha, hit); return hit; }
  const { job, done } = await submitBeats(source, sha, opts.origin ?? "made_here", 1);
  const deadline = Date.now() + (opts.maxMs ?? 15 * 60_000);
  try {
    let data = done;
    if (data) { beatCache.set(sha, data); while (beatCache.size > 20) beatCache.delete(beatCache.keys().next().value!); }
    while (!data && Date.now() < deadline && !opts.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 2000));
      const status = await getBeatsJob(job);
      if (status.state === "done") data = status.data ?? null;
      else if (status.state === "failed" || status.state === "cancelled") throw new StackMusicError(500, status.code ?? "failed");
    }
    if (opts.signal?.aborted || !data) throw new StackMusicError(504, opts.signal?.aborted ? "cancelled" : "timeout");
    beatCache.set(sha, data); while (beatCache.size > 20) beatCache.delete(beatCache.keys().next().value!);
    return data;
  } finally { await deleteBeats(job); }
}
/** The beats worker starts on demand and exits when idle (Stack state "needs-setup" with installed:true), so installed counts as ready. */
export async function beatsReady(): Promise<boolean> {
  try { const b = await (await checked(await request("/stack/v1/beats", {}, 5_000))).json() as { beats?: StackBeatsStatus }; return b.beats?.available === true && (b.beats.ready === true || b.beats.installed === true); } catch { return false; }
}
/** MUSIC-GEN-20c: align only this stretch of the song (seconds from its start); the reply's times stay on the song's own clock. */
export interface AlignWindow { from_s: number; to_s: number }
/** The Stack's longest alignable song. */
export const ALIGN_MAX_SECONDS = 240;
function alignData(value: unknown): StackAlignData | null {
  const data = value as Partial<StackAlignData> | null | undefined;
  if (!data || !Array.isArray(data.words) || !Array.isArray(data.line_starts)) return null;
  const words = data.words.filter((w): w is StackAlignWord => !!w && Number.isFinite(w.t) && Number.isFinite(w.end) && typeof w.text === "string");
  if (words.length !== data.words.length) return null;
  return { words, aligned_words: Number(data.aligned_words) || words.length, total_words: Number(data.total_words) || words.length, line_starts: data.line_starts.map((n) => Number.isInteger(n) ? n : -1) };
}
export async function submitAlign(source: string, source_sha256: string, lyrics: string, origin: "made_here" | "owned_file" = "made_here", waitMs = 1, window?: AlignWindow): Promise<{ job: string; done: StackAlignData | null }> {
  const res = await checked(await request("/v1/audio/align", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source, source_sha256, lyrics, origin, timeout_ms: waitMs, ...(window ? { from_s: window.from_s, to_s: window.to_s } : {}) }) }, 120_000));
  const parsed = await res.json() as { job?: string; data?: unknown };
  if (!parsed.job) throw new StackMusicError(502, "bad_reply");
  return { job: parsed.job, done: res.status === 200 ? alignData(parsed.data) : null };
}
export async function getAlignJob(job: string): Promise<StackAlignJob> {
  const body = await (await checked(await request(`/v1/audio/align/${encodeURIComponent(job)}`))).json() as { state?: string; code?: string | null; data?: unknown };
  return { state: (body.state ?? "failed") as MusicState, code: body.code ?? null, data: alignData(body.data) };
}
export async function deleteAlign(job: string): Promise<void> {
  try { await (await request(`/v1/audio/align/${encodeURIComponent(job)}`, { method: "DELETE" })).arrayBuffer(); } catch { /* the Stack holds the newest twelve only */ }
}
/** Submit, then poll until done: the timed words, or null when the Stack finished with none. Throws StackMusicError (code only) on a refusal or failure. */
export async function alignSong(source: string, source_sha256: string, lyrics: string, opts: { pollMs?: number; maxMs?: number; signal?: AbortSignal; origin?: "made_here" | "owned_file"; window?: AlignWindow } = {}): Promise<StackAlignData | null> {
  const { job, done } = await submitAlign(source, source_sha256, lyrics, opts.origin ?? "made_here", 1, opts.window);
  if (done) { await deleteAlign(job); return done; }
  const deadline = Date.now() + (opts.maxMs ?? 15 * 60_000);
  try {
    while (Date.now() < deadline && !opts.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 2000));
      const status = await getAlignJob(job);
      if (status.state === "done") return status.data ?? null;
      if (status.state === "failed" || status.state === "cancelled") throw new StackMusicError(500, status.code ?? "failed");
    }
    throw new StackMusicError(504, "timeout");
  } finally { await deleteAlign(job); }
}
