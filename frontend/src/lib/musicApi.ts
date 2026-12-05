// MUSIC-GEN-04: the song card's calls to Home (`/api/music`). Data only; nothing here draws. The routes belong to
// backend/src/routes/music.ts: the card, Stop, Use this version and the file URLs. There is no Make another or Try
// again route yet, so the card offers neither.
import { requestJson } from "@/lib/api";

export interface MusicVersion { id: string; label: string; url: string; /** Canonical media item used by the person's liked collection and playback history. */ media_id?: string | null; /** File availability and browser media type for playback. */ has_file?: boolean; media_type?: string; /** MP-05: the seed this version was made with. */ seed?: number | null }
export interface MusicCard {
  /** The chat the card lives in; null for a temporary one. */ conversation_id?: string | null; /** A split of an audio file the person owns, not a song made here. */ made_from_file?: boolean;
  id: string;
  task: string;
  state: "queued" | "running" | "done" | "failed" | "cancelled";
  /** Why a failed card failed, as a stable code; null when it did not fail. */
  error_code?: string | null;
  /** TIER-PRIO-07: set while the card asks whether to make it now with the level it can run at and this person may answer; null otherwise. */
  fit_ask?: { job_id: string; picked?: string | null; actual?: string | null } | null;
  stage: string | null;
  /** The plain stage label for the current short stage, or the shared busy line while queued. */
  stage_label: string;
  stages: Array<{ id: string; label: string }>;
  stage_index: number;
  /** 0 to 1. */
  progress: number;
  eta_seconds: number | null;
  position: number | null;
  error_line: string | null;
  cover_url: string | null;
  cover_versions: { id: string; url: string }[];
  /** A remix, extension or new length still being made on this song; null when none is. */
  making_version?: { stage_label: string; progress: number; eta_seconds: number | null; position: number | null } | null;
  cover_pending: boolean;
  /** MP-05: the seed of the take or version on show, and the take group when the song was asked for as several takes (its versions are the takes). */
  seed?: number | null; takes?: { group: string; index: number; total: number } | null;
  /** Set when a request for several takes ended early because the next take could not start; the line says why in plain words. */
  takes_stopped?: { code: string; took: number; wanted: number } | null; takes_stopped_line?: string | null;
  /** Oldest first. Each url is the owner's own audio, with Range support. */
  versions: MusicVersion[];
  current_id: string | null;
  /** The kind of the version on show: quick (the hook) or full (every part). */
  sound?: { loop: boolean; surprise: boolean; engine?: "sfx"; looped?: boolean; /** The person's own words, set only when a short request was expanded. */ asked?: string; trimTo?: number; trimmed?: boolean; takes?: { group: string; index: number; total: number } | null } | null;
  speech?: { voice_name: string } | null;
  score?: { source_title: string; notes: Array<{ start: number; end: number; pitch: number; velocity: number }>; tempo_bpm: number; note_count: number; midi_url: string | null; media_id: string | null } | null;
  length: "quick" | "full";
  /** The maker the shown version really used: quick is Standard, detailed is Boost, max is Max. A Max song made without the Max models says detailed. */
  quality: "quick" | "detailed" | "max";
  /** Whether this person may make the song again at Boost here. */
  boost_offered: boolean;
  /** Whether this person is shown Max on the Quality control (the engine offers a Max maker and they hold Max). */
  max_offered?: boolean;
  /** Whether the Max music models are installed; Max is shown but not selectable until they are. */
  max_installed?: boolean;
  cut: "asked" | "ceiling" | null;
  max_seconds: number | null;
  title: string | null;
  description: string | null;
  /** The person's own idea, set only when Home replaced it with a style description (then `description` holds that style); null or absent otherwise. */
  asked?: string | null;
  /** The owner's own words; null when there are none. */
  lyrics: string | null;
  /** `words` (each with start and end seconds) is present on a line once the song's words were timed (MUSIC-GEN-20b); the kit wipes the highlight word by word. */
  timed_lyrics: { t: number; line: string; section: string | null; secondary?: string; pronunciation?: string; words?: { t: number; end: number; text: string }[] }[] | null;
  duration_s: number | null;
  /** ISO time the song was asked for. */
  started_at: number;
}
/** MP-04: one Studio effect. `from_s` and `to_s` limit it to a range; left out, it acts on the whole song. */
export interface EffectBody {
  change: "gain" | "reverse" | "speed" | "pitch" | "remove_silence" | "limit" | "echo" | "reverb" | "eq" | "denoise" | "compress" | "pan";
  amount?: number; preset?: "bass_boost" | "treble_boost" | "vocal_clarity" | "warm"; bands?: number[];
  compressor?: { threshold_db: number; ratio: number; attack_ms: number; release_ms: number; makeup_db: number };
  from_s?: number; to_s?: number; file_id?: string;
}
export interface MusicStatus { can_make: boolean; engine_ready: boolean; /** Why songs can or cannot be made now. Absent on an older hub: `can_make` true is ready, false is not installed. */ engine_state?: "ready" | "starting" | "not_installed" | "unreachable"; /** The sound-effects model is ready (absent on an older hub). */ sound_model?: boolean; /** A sound can be made now, by either model (absent on an older hub: use can_make). */ can_make_sound?: boolean; /** False when this computer has no ffmpeg, so effects and wav/flac downloads are off. */ file_effects?: boolean; /** The quality levels this person can ask for now. Absent on an older hub: Standard only. */ tiers?: Array<"standard" | "boost" | "max">; limits: { min_seconds: number; max_seconds: number } | null }

export interface MakeSongBody { idea: string; lyrics?: string; instrumental?: boolean; title?: string; length?: "quick" | "full"; language?: string; bpm?: number; key?: string; /** MP-05: 1 to 3 takes (one card, one job each) and the seed of the first take. */ takes?: number; seed?: number; tier?: "standard" | "boost" | "max"; song_style?: string; band?: string }
/** MUSIC-CREATE-PREVIEW: the song sheet Home writes before anything is made (`POST /api/music/songs/draft`), and how its words fit (`POST /api/music/songs/plan`). */
export interface DraftSongBody { idea: string; language?: string; length?: "quick" | "full"; theme_seed?: string; tags?: string[]; instrumental?: boolean }
export interface DraftSheet { title: string; caption: string; lyrics: string; instrumental: boolean; language: string; bpm: number | null; key: string | null; seconds: number; cut: boolean }
export interface PlanSongBody { lyrics: string; instrumental?: boolean; length?: "quick" | "full"; seconds?: number }
export interface SongPlan { seconds: number; max_seconds?: number; cut_lines: number; cut: boolean }
export interface MakeSoundBody { description: string; seconds?: number; loop?: boolean; stick_to_words?: boolean; takes?: number }
export interface SavedSound { id: string; title: string; duration_s: number; src: string; loop: boolean; job_id?: string | null }
export interface SoundTake { job_id: string; index: number; total: number; state: "queued" | "running" | "done" | "failed" | "cancelled"; file_id: string | null; src: string | null; saved: boolean; loop: boolean; seconds: number | null }
export interface SongDetailChanges { title?: string; lyrics?: string; description?: string; bpm?: number; key?: string }
export interface FileEditBody { file_id: string; change: "restyle" | "instrumental" | "parts" | "stems" | "voice_swap"; voice?: string; style?: string; parts?: { keep?: string[]; drop?: string[] } }

export const musicApi = {
  scoreStatus: () => requestJson<{ installed: boolean }>("/api/music/score/status"),
  status: () => requestJson<MusicStatus>("/api/music/status"),
  card: (id: string, signal?: AbortSignal) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}`, signal ? { signal } : {}),
  stop: (id: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Makes an older version the one the next edit starts from. The newer versions stay. */
  /** Make it full / Make it quick: the same song made again at the other length, as a new version on this card. */
  setLength: (id: string, length: "quick" | "full", fileId?: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/length`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ length, ...(fileId ? { file_id: fileId } : {}) }) }),
  /** Make it Boost / Make it Standard: the same song made again with the other maker, as a new version on this card. */
  setTier: (id: string, tier: "standard" | "boost" | "max", fileId?: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/quality`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fileId ? { tier, file_id: fileId } : { tier }) }),
  /** Delete a song: it, its versions and its covers move to Trash together. */
  remove: (id: string) => requestJson<{ deleted: number; trash_until: string | null }>(`/api/music/jobs/${encodeURIComponent(id)}/delete`, { method: "POST" }),
  revise: (id: string, change: string, fileId?: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/revise`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ change, ...(fileId ? { file_id: fileId } : {}) }) }),
  extend: (id: string, body: { add_s: number; at: "start" | "end"; file_id?: string }) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/extend`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  repaint: (id: string, body: { from_s: number; to_s: number; lyrics?: string; file_id?: string }) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/repaint`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  restyle: (id: string, body: { style: string; strength?: number; lyrics?: string; file_id?: string }) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/restyle`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  /** Make a song from the Make a song page: the same path the generate_music tool runs. Answers with the card, still being made. */
  makeSong: (body: MakeSongBody) => requestJson<MusicCard>("/api/music/songs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  /** Writes the title, words, style, tempo and key and stops: no song is started and nothing is saved. */
  draftSong: (body: DraftSongBody, signal?: AbortSignal) => requestJson<DraftSheet>("/api/music/songs/draft", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }),
  /** How long a song these words make and how many lines would be cut. Writes nothing. */
  planSong: (body: PlanSongBody, signal?: AbortSignal) => requestJson<SongPlan>("/api/music/songs/plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }),
  makeSound: (body: MakeSoundBody) => requestJson<MusicCard>("/api/music/sounds", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  makeSpeech: (body: { script: string; voice: string; delivery?: string }) => requestJson<MusicCard>("/api/music/speeches", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  score: (id: string, fileId: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/score`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file_id: fileId }) }),
  listSpeeches: () => requestJson<MusicCard[]>("/api/music/speeches"),
  saveSpeech: (jobId: string) => requestJson<{ item_id: string }>(`/api/music/speeches/${encodeURIComponent(jobId)}/save`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) }),
  saveSound: (jobId: string) => requestJson<{ id: string }>(`/api/music/sounds/${encodeURIComponent(jobId)}/save`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ item_id: jobId }) }),
  listSounds: () => requestJson<SavedSound[]>("/api/music/sounds"),
  /** The takes one sound request made, in order. */
  soundTakes: (group: string) => requestJson<SoundTake[]>(`/api/music/sounds/takes/${encodeURIComponent(group)}`),
  /** Lay a made sound into a song at a start time: a new version of the song; the first version stays. */
  addSoundToSong: (soundJobId: string, body: { song_id: string; start_s: number; file_id?: string }) => requestJson<MusicCard>(`/api/music/sounds/${encodeURIComponent(soundJobId)}/add-to-song`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  /** A new title, words, style, tempo or key: a new version on the same card. */
  details: (id: string, changes: SongDetailChanges, fileId?: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/details`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...changes, ...(fileId ? { file_id: fileId } : {}) }) }),
  stems: (id: string, fileId?: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/stems`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fileId ? { file_id: fileId } : {}) }),
  stemsFromFile: (fileId: string) => requestJson<MusicCard>("/api/music/stems/from-file", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file_id: fileId }) }),
  editFromFile: (body: FileEditBody) => requestJson<MusicCard>("/api/music/from-file/edit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  newCover: (id: string, prompt: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/cover`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }) }),
  /** PAR8a: change the song's title only; no new version. */
  rename: (id: string, title: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/rename`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) }),
  /** R8: make the shown version again from its saved recipe (same seed and length); 422 when the song has none. */
  rerender: (id: string, fileId?: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/rerender`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fileId ? { file_id: fileId } : {}) }),
  useVersion: (id: string, fileId: string) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/use`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file_id: fileId }) }),
  /** MP-04: make a new version of the song with an effect (ffmpeg in Home). The earlier versions stay; Undo is `useVersion` on the one before. */
  effect: (id: string, body: EffectBody) => requestJson<MusicCard>(`/api/music/jobs/${encodeURIComponent(id)}/effect`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  /** MP-04: a download of one version as wav or flac (m4a is `fileUrl`). */
  exportUrl: (fileId: string, format: "m4a" | "wav" | "flac") => (format === "m4a" ? `/api/music/files/${encodeURIComponent(fileId)}` : `/api/music/files/${encodeURIComponent(fileId)}/as/${format}`),
  /** A personal download of one version (never the commercial purpose). */
  fileUrl: (fileId: string) => `/api/music/files/${encodeURIComponent(fileId)}`,
};
