// Home speaks to the Stack by role: one client per Stack, loopback
// only, every call bounded, every failure mapped to the kind the Stack
// stated, and the engine identity read from the reply's headers instead
// of probing a process.

import { TIMEOUTS } from "@/lib/timeouts";
import { stackFetch } from "./stackFetch";
import { withStackCaller } from "./caller";
import { withTimeout } from "@maipai/core/src/withTimeout";
import type { SttEndpointResponse } from "@maipai/spec/voice/ts/sttTypes.js";
import type { FaceAttributes } from "@maipai/spec/gen/ts/face-attributes.js";
import type { VoiceTone } from "@maipai/spec/gen/ts/voice-tone.js";
import { StackJob as StackJobSchema } from "@maipai/spec/stack/ts/stack-job.js";
import type { StackPartList } from "@maipai/spec/stack/ts/stack-part-list.js";
import type { StackJobsCatalogRead } from "./jobsCatalogShape";
import { hostLabel, type EngineIdentity } from "../engineIdentity";
import { StackError, type StackErrorKind } from "./errors";
import { assertStackUrlAllowed, defaultStackBaseUrl } from "../ports";
import { dataDir } from "../paths";
import { STACK_REQUEST_TIMEOUT_MS, CONVERTED_SPEECH_TIMEOUT_MS, STACK_CODING_TIMEOUT_MS, STACK_JOB_TIMEOUT_MS, SEGMENT_SOURCE_TIMEOUT_MS } from "../timeouts";
export { CONVERTED_SPEECH_TIMEOUT_MS } from "../timeouts";
import { StackVoiceSchema, type StackSelfHeal } from "./types";
import { StackWatchStatusSchema, StackWatchSchema, parseSseChunk, watchEventFrom, type StackWatch, type StackWatchEvent, type StackWatchRegistration, type StackWatchStatus } from "./watch";
import { browserEventFrom, type BrowserNeedsPersonEvent } from "./browserEvents";
import type { DiskPlan } from "../../../../shared/diskPlanMath";
import type { TokenCountRequest, TokenCountResponse } from "@maipai/spec/stack/ts/token-count.js";
import type {
  RoleRequest,
  RoleReplyHeaders,
  StackJob,
  HealthItem,
  StackSetting,
  RolesListResponse,
  EnginesListResponse,
  BudgetResponse,
  FailureBody,
  StackUpdatesState,
  StackEngineApplyResult,
  StackEngineRollbackResult,
  StackStorageSweepResult,
  StackCheckRun,
  FitPlanRequest,
  StackFitPlan,
  StackVoice,
  StackMemoryLedger,
  StackDailyResources,
  StackDevLoad,
  StackCapabilities,
  StackReclaimList,
  StackReclaimResult,
  StackMemoryWatchdog,
} from "./types";


const DEFAULT_TIMEOUT_MS = STACK_REQUEST_TIMEOUT_MS;
const CODING_FIRST_BYTE_MS = STACK_CODING_TIMEOUT_MS;

const KIND_BY_STATUS: Record<number, StackErrorKind> = {
  400: "unknown",
  409: "unverified",
  499: "cancelled",
  503: "offline",
  504: "timeout",
};

/** CAPTION-01g: what a finished transcription job returns. `speaker`, `speakers` and `diarization*` appear only when the job asked to diarize. */
export type TranscriptionJobData = {
  language: string;
  segments: Array<{
    start: number;
    end: number;
    text: string;
    speaker?: string;
    words?: Array<{ start: number; end: number; text: string; confidence?: number; speaker?: string }>;
  }>;
  speakers?: Array<{ id: string; label: string }>;
  diarization?: "done" | "unavailable";
  diarization_note?: string;
};

export interface StackInstallModel {
  id: string; role: string; repo?: string; url: string; sha256: string; approx_bytes?: number;
  licence: string; revision: string; engine?: string; archive?: boolean; hub_file?: string;
  starter: boolean; installed: boolean;
}
export interface StackInstallPlan {
  level: "minimal" | "moderate" | "recommended" | null;
  tier: "p16" | "p32" | "p64" | "p128" | null;
  label: string;
  memory_gb: number;
  memory_source: "unified" | "graphics" | "override" | "unknown";
  models: StackInstallModel[];
  total_bytes: number;
  remaining_bytes: number;
  free_disk_bytes: number | null;
  fits_disk: boolean | null;
  /** What each install costs on disk, per component (the Stack's disk plan); absent on a Stack older than the disk plan. */
  disk?: DiskPlan | null;
  /** The pinned files of the picture and video rows, shaped as pull bodies; not in `models`. */
  optional_models?: StackInstallModel[];
}

/** The shape of GET /stack/v1/search `ddgs`: `url` is set only while `state` is "ready". */
export interface StackSearchServiceStatus {
  state: "unsupported" | "disabled" | "building" | "starting" | "ready" | "failed";
  url: string | null;
  phase: string | null;
  reason: string | null;
  restarts: number;
  library: { name: "ddgs"; version: string };
}

/** GET /stack/v1/image-tools (IMAGETOOLS-01): the editing tools' state, models and limits. */
export interface StackImageToolsStatus {
  state: "unsupported" | "needs-setup" | "building" | "idle" | "running";
  phase: string | null;
  vision: boolean;
  models: Record<string, boolean>;
  limits: Record<string, number>;
  operations: string[];
  reason: string | null;
}
export interface StackTalkFramesStatus { state: "unsupported" | "needs-setup" | "building" | "idle" | "running"; installed?: boolean; environmentReady?: boolean; models?: Record<string, boolean>; modelsVerified?: boolean; reason?: string | null }
/** The face landmarks of one picture, `[x, y]` pairs in that picture's pixels (MAKER-B2); `points` holds all 203. */
export interface StackFaceLandmarks { outerLips: number[][]; innerLips: number[][]; nose: number[][]; contour: number[][]; points: number[][]; [more: string]: unknown }
export interface StackTalkFramesBody { job: string; sourceEye?: number; sourceLip?: number; sourceLandmarks?: StackFaceLandmarks | null; frames?: Array<{ kind: string; ratio: number; landmarks?: StackFaceLandmarks | null }> }
export type StackTalkFramesReply = { kind: "done"; body: StackTalkFramesBody } | { kind: "running"; job: string };
/** One finished edit as POST /v1/images/edits states it: a PNG with no metadata. */
export interface StackImageEditItem { b64_json: string; width: number; height: number; content_type: string; operation: string; engine?: string; model?: string; ms?: number }
export interface StackFoundObject { query: string; score: number; box: [number, number, number, number] }
export type StackFindObjectsResult = { state: "ok"; objects: StackFoundObject[]; model: string; cost: { ms: number } } | { state: "unavailable" };
/** DISK-GUARD-03: local mirror of the worktree Stack disk endpoint until this wire shape is pinned in @maipai/spec. */
export interface StackDiskReading { level: "normal" | "warn" | "critical"; volumes: Array<{ path: string; free_bytes: number; total_bytes: number; level: "normal" | "warn" | "critical"; warn_bytes: number; critical_bytes: number }>; missing: Array<{ role: string; model: string; part_id?: string; override?: boolean; missing_paths: string[] }> }
/** DISK-GUARD-04: local mirror of Stack tidy plan/run responses. */
export interface StackTidyItem { id: string; kind: "superseded" | "orphan_folder" | "partial_download"; bytes: number; reason: string; blocked: string | null }
export interface StackTidyPlan { reclaimable_bytes: number; items: StackTidyItem[] }
export type StackImageEditReply = { kind: "done"; job: string; item: StackImageEditItem } | { kind: "running"; job: string };

/** The coding role's four generation paths on the Stack (CODE-STACK-01). */
export type CodingWirePath = "/v1/messages" | "/v1/messages/count_tokens" | "/v1/responses" | "/v1/chat/completions";
/** The coding role's one served model as `GET /v1/models?role=coding` lists it. */
export interface StackCodingModels { object: "list"; data: Array<{ id: string; role?: string; context_length?: number; thinking_budget_ceiling?: number; shares_chat?: boolean; effort_levels?: unknown }> }
/** PREP-52: GET /v1/models, every role and model; the chat and coding entries may list `effort_levels`. */
export interface StackRoleModels { object: "list"; data: Array<{ id: string; role?: string; effort_levels?: unknown }> }
/** TIER-WIRE-02: how the Stack answered a Reduced chat request. `waiting` is a chat turn in flight (try again at the next turn boundary); `unsupported` is a Stack without the route. */
/** TIER-STATUS-01: the governor's own Max window as GET /stack/v1/memory reports it. Absent on a Stack older than the field. */
export interface StackMaxWindow { state: "none" | "draining" | "open"; owner: string | null; since: string | null }
export type StackReducedResult =
  | { state: "ok"; reduced: boolean; swapMs?: number }
  | { state: "waiting"; reduced: boolean }
  | { state: "unsupported" }
  | { state: "refused"; reason: string };

type YouTubeMusicTrack = { id: string; title: string; artist?: string; album?: string; duration?: string; thumbnails?: unknown; explicit: boolean; artist_id?: string; album_id?: string };
export type YouTubeMusicArtist = { name: string; about?: string; songs: YouTubeMusicTrack[]; albums: Array<{ id: string; title: string; year?: string; explicit: boolean }> };
export type YouTubeMusicAlbum = { title: string; artist?: string; year?: string; tracks: YouTubeMusicTrack[] };
export type YouTubeMusicExplore = { genres: Array<{ id: string; title: string }>; songs: YouTubeMusicTrack[] };

export interface StackClient {
  /** Person-started YouTube Music catalog reads. */
  youtubeMusicSearch?(body: { query: string; audience: "adult" | "child" }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<{ id: string; title: string; artist?: string; album?: string; duration?: string; thumbnails?: unknown; explicit: boolean; artist_id?: string; album_id?: string }> }>;
  youtubeMusicRadio?(body: { video_id: string; audience: "adult" | "child"; continuation?: string }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<{ id: string; title: string; artist?: string; album?: string; duration?: string; thumbnails?: unknown; explicit: boolean; artist_id?: string; album_id?: string }>; continuation?: string }>;
  youtubeMusicExplore?(body: { audience: "adult" | "child" }, opts?: { signal?: AbortSignal }): Promise<YouTubeMusicExplore>;
  youtubeMusicGenre?(body: { id: string; audience: "adult" | "child" }, opts?: { signal?: AbortSignal }): Promise<{ title: string; songs: YouTubeMusicTrack[] }>;
  youtubeMusicArtist?(body: { id: string; audience: "adult" | "child" }, opts?: { signal?: AbortSignal }): Promise<YouTubeMusicArtist>;
  youtubeMusicAlbum?(body: { id: string; audience: "adult" | "child" }, opts?: { signal?: AbortSignal }): Promise<YouTubeMusicAlbum>;
  /** Outbound destinations declared by the Stack. Home checks the service wall before a saved-video job. */
  privacy?(opts?: { signal?: AbortSignal }): Promise<{ rows?: Array<{ id?: string }> }>;
  /** Background channel metadata, through the Stack service wall. */
  youtubeFeed?(body: { channel: string; background?: boolean }, opts?: { signal?: AbortSignal }): Promise<{ channel_id: string; channel_title: string; items: Array<{ id: string; title: string; published: string | null; short?: boolean }> }>;
  /** YT-ASK-01: interactive relay session and its on-demand transcript. */
  youtubeSession?(body: { video: string; audience: "adult" | "child" }, opts?: { signal?: AbortSignal }): Promise<{ session: string; expires_at: string; duration?: number; live: boolean; tracks: unknown[] }>;
  youtubeTranscript?(session: string, body?: { language?: string }, opts?: { signal?: AbortSignal }): Promise<{ language: string; source: string; translated_from?: string; cues: Array<{ start_s: number; end_s: number; text: string }> }>;
  youtubeSearch?(body: { query: string; filter: "all" | "video" | "short" | "playlist" | "channel"; safe: "strict" | "off"; audience: "adult" | "child"; continuation?: string }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<Record<string, unknown>>; continuation?: string }>;
  youtubeChannel?(body: { id: string; tab: "videos" | "shorts" | "playlists" | "live"; audience: "adult" | "child"; continuation?: string }, opts?: { signal?: AbortSignal }): Promise<{ header: Record<string, unknown>; items: Array<Record<string, unknown>>; continuation?: string }>;
  youtubePlaylist?(body: { id: string; audience: "adult" | "child"; continuation?: string }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<Record<string, unknown>>; continuation?: string }>;
  youtubeComments?(body: { video: string; audience: "adult" | "child"; continuation?: string }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<Record<string, unknown>>; continuation?: string }>;
  youtubeRelated?(body: { video: string; audience: "adult" | "child"; continuation?: string }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<Record<string, unknown>>; continuation?: string; altered?: boolean }>;
  youtubeSuggest?(body: { query: string; audience: "adult" | "child" }, opts?: { signal?: AbortSignal }): Promise<{ suggestions: string[] }>;
  youtubeDiscover?(body: { kind: "popular" | "trending"; audience: "adult" | "child" }, opts?: { signal?: AbortSignal }): Promise<{ items: Array<Record<string, unknown>> }>;
  youtubeImage?(body: { kind: "video" | "channel" | "banner"; id: string; frame?: boolean }, opts?: { signal?: AbortSignal }): Promise<{ bytes: Uint8Array; contentType: string }>;
  releaseMediaOutput?(jobId: string, opts?: { signal?: AbortSignal }): Promise<{ released: boolean }>;
  /** POST /v1/audio/events: bounded raw mono PCM classification; the Stack drops the audio after the call. */
  audioEvents?(pcm16: Uint8Array, sampleRate: number, opts?: { signal?: AbortSignal }): Promise<{ data: { events: Array<{ class: string; score: number }> }; identity: EngineIdentity }>;
  /** POST /v1/audio/voice-tone: bounded raw mono PCM in, how it sounded out; the Stack drops the audio after the call. */
  voiceTone?(pcm: Int16Array, sampleRate: number, opts?: { signal?: AbortSignal }): Promise<{ data: VoiceTone; identity: EngineIdentity }>;
  disk?(opts?: { signal?: AbortSignal }): Promise<StackDiskReading>;
  diskConfig?(body: { warn_free_gb: number; critical_free_gb: number }, opts?: { signal?: AbortSignal }): Promise<unknown>;
  /** PUT /stack/v1/storage/declared-folders (STORAGE-DECLARED-01): Home's data and backup folders, replacing what it sent before. Absent on a Stack older than the route. */
  declareFolders?(body: { owner: string; label: string; folders: { id: string; label: string; path: string; kind: "data" | "backups" }[] }, opts?: { signal?: AbortSignal }): Promise<unknown>;
  installPart?(id: string, opts?: { signal?: AbortSignal }): Promise<unknown>;
  tidyPlan?(opts?: { signal?: AbortSignal }): Promise<StackTidyPlan>;
  tidyRun?(dryRun: boolean, opts?: { signal?: AbortSignal }): Promise<{ dry_run: boolean; removed: StackTidyItem[]; skipped: StackTidyItem[] }>;
  /** POST /v1/audio/speaker-embedding: one local, in-memory voice embedding. */
  speakerEmbedding(form: FormData, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<{ data: { model_id: string; dim: number; embedding: number[] }; identity: EngineIdentity }>;
  /** POST /v1/audio/separate: one utterance in, two voice streams out, each scored against the reference prints (1 to 8) and with its share of the clip. The Stack keeps nothing. Absent on a Stack older than the route. */
  audioSeparate?(body: { audio_base64: string; reference_embeddings?: number[][] }, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<{ data: { model_id: string; sample_rate: number; streams: Array<{ audio_base64: string; score: number | null; share: number }>; ms: number }; identity: EngineIdentity }>;
  /** POST /v1/video/split: one video in, its changed frames and sound track out; the Stack keeps nothing. */
  videoSplit(form: FormData, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<{ data: { frames: Array<{ at_ms: number; jpeg_b64: string }>; audio_wav_b64: string | null; duration_ms: number }; identity: EngineIdentity }>;
  /** POST /v1/images/body/keypoints: one picture in, the joints of every person in it out with a posture read. The Stack drops the picture after the call. */
  bodyKeypoints(form: FormData, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<{ data: { people: Array<{ keypoints: Record<string, { x: number; y: number; confidence: number }>; posture: "upright" | "lying" | "unknown" }> }; identity: EngineIdentity }>;
  mediaRoots(opts?: { signal?: AbortSignal }): Promise<{ read: string[]; write: string[] }>;
  setMediaRoots(roots: { read: string[]; write: string[] }, opts?: { signal?: AbortSignal }): Promise<{ read: string[]; write: string[] }>;
  /** CODE-API-01: POST a coding wire request and hand back the engine's reply as the Stack sent it (status, headers, body stream), including a 4xx or 5xx, which the caller maps. Only a Stack that cannot be reached throws. Optional: an older client has no coding wires. */
  codingWire?(path: CodingWirePath, body: Record<string, unknown>, opts?: { signal?: AbortSignal; headers?: Record<string, string> }): Promise<{ status: number; headers: Headers; body: ReadableStream<Uint8Array> | null }>;
  /** CODE-SANDBOX-01: one call to /stack/v1/sandboxes[/...] with Home's token and caller header; hands back the Stack's reply as sent (status, headers, body stream), a 4xx or 5xx included, which lib/codingSandbox.ts maps. Only a Stack that serves the sandbox routes needs it. */
  /** Making a voice: one call to the Stack's /v1/voice routes (prepare recordings, train a converter) with Home's token; hands back the Stack's reply as sent, a 4xx or 5xx included. A form body is sent as multipart. */
  voiceMakeCall?(method: "GET" | "POST" | "DELETE", path: string, body?: FormData | Record<string, unknown>, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<Response>;
  sandboxCall?(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<{ status: number; headers: Headers; body: ReadableStream<Uint8Array> | null }>;
  /** CODE-API-01: GET /v1/models?role=coding (the one served model, with its context length and thinking ceiling). */
  codingModels?(opts?: { signal?: AbortSignal }): Promise<StackCodingModels>;
  /** PREP-52: GET /v1/models (every role), read for the chat entry's Boost and Max levels. */
  roleModels?(opts?: { signal?: AbortSignal }): Promise<StackRoleModels>;
  /** POST /v1/chat/completions. For `stream: true` the Response body reader
   * and its headers come back, not parsed data. */
  chat(request: RoleRequest, opts?: { signal?: AbortSignal; /** Replaces the client timeout for this one call (ms). */ timeoutMs?: number }): Promise<
    | { data: Record<string, unknown>; identity: EngineIdentity }
    | { stream: ReadableStream<Uint8Array>; headers: Headers }
  >;
  embeddings(request: RoleRequest, opts?: { signal?: AbortSignal }): Promise<{ data: Record<string, unknown>; identity: EngineIdentity }>;
  /** POST /v1/tokenize (STACK-TOKENIZE-01): the chat engine's own token
   * count on its own template render; a 501 is an engine that cannot
   * count, never an estimate. */
  tokenize(request: TokenCountRequest, opts?: { signal?: AbortSignal }): Promise<{ data: TokenCountResponse; identity: EngineIdentity }>;
  transcribe(form: FormData, opts?: { signal?: AbortSignal }): Promise<{ data: { text: string; detected_language?: "en" | "es" | "pt" | "und"; language_confidence?: number; text_confidence?: number }; identity: EngineIdentity }>;
  /** CAPTION-01b: start a timed long-file transcription job and return its completed result or progress handle. */
  transcriptionJob?(body: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<{ data: { data: TranscriptionJobData | null; job: string }; identity: EngineIdentity }>;
  /** POST /v1/audio/endpoint: has the speaker finished? (DUPLEX-02, Smart Turn v3.2 in the Stack). */
  endpoint(form: FormData, opts?: { signal?: AbortSignal }): Promise<{ data: SttEndpointResponse; identity: EngineIdentity }>;
  /** POST /v1/audio/speech; returns the streamed WAV Response. */
  speak(form: FormData, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<Response>;
  /** POST /stack/v1/voices/{id}/preview; an intentionally unbounded first download/render. */
  voicePreview(id: string, opts?: { signal?: AbortSignal }): Promise<Response>;
  /** POST /v1/images/generations; returns the job. */
  imageJob(request: RoleRequest, opts?: { signal?: AbortSignal }): Promise<StackJob>;
  /** GET /stack/v1/image-tools. */
  imageTools(opts?: { signal?: AbortSignal }): Promise<StackImageToolsStatus>;
  /** The `talk_frames` block of GET /stack/v1/image-tools (the Talking pictures engine: state, whether its weights are all present). */
  talkFramesStatus?(opts?: { signal?: AbortSignal }): Promise<StackTalkFramesStatus>;
  /** POST /v1/images/looks (LOOK-01): one JPEG in, the Stack's look out (objects, scene, cost). The reply is returned as the Stack sent it;
   * lib/robotVision.ts reads the fields it keeps. Refusals are StackErrors (413, 415, 422 detail_unavailable, 429, 503, 500). */
  look(form: FormData, opts?: { signal?: AbortSignal }): Promise<unknown>;
  /** POST /v1/images/faces/attributes: one transient JPEG and its face boxes in, a guess per face out. */
  faceAttributes?(form: FormData, opts?: { signal?: AbortSignal }): Promise<FaceAttributes>;
  /** POST /v1/images/hands/landmarks: one transient JPEG in, normalized landmarks and handedness out. */
  handLandmarks(form: FormData, opts?: { signal?: AbortSignal }): Promise<unknown>;
  /** POST /v1/images/places/fingerprint (PLACE-01): one JPEG in (optional crop box and masks), one fingerprint vector out as base64 float32. Nothing is kept. */
  placeFingerprint(form: FormData, opts?: { signal?: AbortSignal }): Promise<unknown>;
  /** POST /v1/images/things/fingerprint: one JPEG in (form fields `image` and `source`), one fingerprint vector out as base64 float32 with its dims and model. Nothing is kept. */
  thingFingerprint(form: FormData, opts?: { signal?: AbortSignal }): Promise<unknown>;
  /** POST /v1/images/objects/find: transient JPEG and fixed query words; unavailable on old Stacks or while model is missing/loading. */
  findObjects(form: FormData, opts?: { signal?: AbortSignal }): Promise<StackFindObjectsResult>;
  /** POST /v1/images/text/read: one JPEG in, the words on it out as `{ lines: [{ text, box }], language }`. */
  readPictureText(form: FormData, opts?: { signal?: AbortSignal }): Promise<unknown>;
  /** POST /v1/images/edits: 200 is the finished PNG, 202 a job to poll (`job()`), fetch with `imageEditResult()` and stop with `cancelJob()`. */
  imageEdit(form: FormData, opts?: { signal?: AbortSignal }): Promise<StackImageEditReply>;
  /** GET /v1/images/edits/{job}: the PNG a finished edit made (the Stack keeps it in memory a few minutes). */
  imageEditResult(job: string, opts?: { signal?: AbortSignal }): Promise<Uint8Array>;
  /** POST /v1/images/talk-frames (TALK-06, landmarks MAKER-B2): `lip` ratios in, one still per ratio out. 200 carries the frames; 202 a job to poll (`job()`, its result carries the same fields). Optional so an older Stack or a test double without it still type-checks. */
  talkFrames?(form: FormData, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<StackTalkFramesReply>;
  /** GET /v1/images/talk-frames/{job}/{index}: one frame's PNG (kept ten minutes). */
  /** POST /v1/videos/talking-head (multipart): a lip-synced clip of one face for one spoken line. 200 means finished; 202 means still running (poll `job`). */
  talkingHead?(form: FormData, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<{ kind: "done" | "running"; job: string }>;
  /** GET /v1/videos/talking-head/{job}/clip.mp4: the finished clip's bytes. */
  talkingHeadClip?(job: string, opts?: { signal?: AbortSignal }): Promise<Uint8Array>;
  talkFramePicture?(job: string, index: number, opts?: { signal?: AbortSignal }): Promise<Uint8Array>;
  submitJob(request: { kind: string; role?: string | null; input?: Record<string, unknown> }, opts?: { signal?: AbortSignal }): Promise<StackJob>;
  correctMediaSegment?(segmentId: string, status: "confirmed" | "rejected", opts?: { signal?: AbortSignal; range?: { startSec: number; endSec: number } }): Promise<unknown>;
  /** AD-SKIP-WATCH-01: POST /stack/v1/watches. Idempotent by feed address (a second call updates the interval). Optional so an older Stack or a test double without it still type-checks. */
  registerWatch?(body: StackWatchRegistration, opts?: { signal?: AbortSignal }): Promise<StackWatch>;
  /** GET /stack/v1/watches/status?feedUrl=: the watch and its newest episodes, or null when the Stack has none for that address (404). */
  watchStatus?(feedUrl: string, opts?: { signal?: AbortSignal }): Promise<StackWatchStatus | null>;
  /** DELETE /stack/v1/watches/{id}: stops polling and forgets the episode rows; the segment records by file hash stay. A watch already gone is not an error. */
  deleteWatch?(id: string, opts?: { signal?: AbortSignal }): Promise<void>;
  /** POST /stack/v1/watches/{id}/check: look for new episodes now (202; a poll already running answers with its state). */
  checkWatch?(id: string, opts?: { signal?: AbortSignal }): Promise<void>;
  /** POST /stack/v1/watches/{id}/episodes/retry: requeue a failed episode. */
  retryWatchEpisode?(id: string, guid: string, opts?: { signal?: AbortSignal; enclosureUrl?: string; title?: string }): Promise<void>;
  /** GET /stack/v1/segments/{sha256}/source: the stored copy as a stream, so Home adopts the exact bytes the analysis ran on. */
  fetchSegmentSource?(sha256: string, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<Response>;
  /** GET /stack/v1/segments/{sha256}: the segment record for a file hash, or null when none. */
  segmentRecord?(sha256: string, opts?: { signal?: AbortSignal }): Promise<unknown | null>;
  /** GET /stack/v1/segments/{sha256}/transcript: the timed words of an analysed file, held in the Stack's memory for a while after the analysis; null when it no longer holds them. */
  segmentTranscript?(sha256: string, opts?: { signal?: AbortSignal }): Promise<Array<{ start: number; end: number; text: string }> | null>;
  /** GET /stack/v1/events: holds the feed open and calls `onEvent` for each `watch.*` frame until the signal aborts or the connection ends (then it resolves; the caller reconnects). */
  watchEvents?(onEvent: (event: StackWatchEvent) => void, opts: { signal: AbortSignal }): Promise<void>;
  browserEvents?(onEvent: (event: BrowserNeedsPersonEvent) => void, opts: { signal: AbortSignal }): Promise<void>;
  job(id: string, opts?: { signal?: AbortSignal }): Promise<StackJob>;
  jobs(opts?: { signal?: AbortSignal }): Promise<StackJob[]>;
  cancelJob(id: string, opts?: { signal?: AbortSignal }): Promise<StackJob>;
  roles(opts?: { signal?: AbortSignal }): Promise<RolesListResponse>;
  engines(opts?: { signal?: AbortSignal }): Promise<EnginesListResponse>;
  voices(opts?: { signal?: AbortSignal }): Promise<StackVoice[]>;
  /** CANARY-01: ask the Stack's own supervised restart path for ONE restart of a role's engine (the circuit breaker keeps its count). An older Stack answers 404. */
  /** GPU-HEALTH-01: one tiny shader compile through the Mac's graphics compiler. An older Stack answers 404. */
  gpuHealth?(opts?: { signal?: AbortSignal }): Promise<{ ok: boolean; reason: string | null }>;
  requestSelfHealRestart?(role: string, reason: string, opts?: { signal?: AbortSignal }): Promise<{ accepted: boolean; why: string | null }>;
  engineAction(
    name: string,
    action: "start" | "stop" | "restart" | "install",
    opts?: { signal?: AbortSignal },
  ): Promise<Record<string, unknown>>;
  /** DELETE /stack/v1/engines/{name}/builds/{tag}: remove an installed engine build. The Stack refuses, in a sentence, while the build serves a running role. Optional so an older Stack or a test double without it still type-checks. */
  removeEngineBuild?(name: string, tag: string, opts?: { signal?: AbortSignal }): Promise<{ ok: true }>;
  models(opts?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  modelCatalog(opts?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  /** POST /stack/v1/models: install a pinned model and start its download job. */
  pullModel(body: { id: string; role: string; repo?: string; url: string; sha256: string; approx_bytes?: number; licence: string; revision: string; engine?: string; archive?: boolean; hub_file?: string; component?: string }, opts?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  /** POST /stack/v1/models/inspect: a Hugging Face model file's size, hash, licence and layer shape, read without downloading it (MODEL-ADD-01). The Stack answers 400 with a sentence for a link it refuses. */
  inspectModel?(body: { source: string; file?: string }, opts?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  modelAction(id: string, action: string, opts?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  health(opts?: { signal?: AbortSignal }): Promise<{ health: HealthItem[] }>;
  /** GET /stack/v1/memory. The ledger block is absent on older Stacks. */
  /** GET /stack/v1/capabilities. Absent on older Stacks (404). */
  capabilities?(opts?: { signal?: AbortSignal }): Promise<StackCapabilities>;
  /** GET and POST /stack/v1/memory/reclaim. Absent on older Stacks (404). */
  reclaimList?(opts?: { signal?: AbortSignal }): Promise<StackReclaimList>;
  reclaimRun?(opts?: { signal?: AbortSignal }): Promise<StackReclaimResult>;
  memory?(opts?: { signal?: AbortSignal }): Promise<{ ledger?: StackMemoryLedger; watchdog?: StackMemoryWatchdog; dev_load?: StackDevLoad; reduced_chat?: boolean; max_window?: StackMaxWindow }>;
  /** POST /stack/v1/tiers/reduced `{on}` (TIER-WIRE-02): enter, renew (`on: true` again) or leave the Reduced chat model. Absent on a Stack that cannot (the method is optional, and a 404 answers `unsupported`). */
  setReducedChat?(on: boolean, opts?: { signal?: AbortSignal }): Promise<StackReducedResult>;
  /** GET /stack/v1/memory/daily?days=N. Absent on older Stacks. */
  memoryDaily?(days: number, opts?: { signal?: AbortSignal }): Promise<{ days: StackDailyResources[] }>;
  /** GET /stack/v1/memory/daily?days=N. Absent on older Stacks. */
  memoryDaily?(days: number, opts?: { signal?: AbortSignal }): Promise<{ days: StackDailyResources[] }>;
  healthFix(code: string, opts?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  /** ROBUST-01: crashes per day and the Stack's own restarts; absent on a Stack older than the route. */
  selfHeal?(opts?: { signal?: AbortSignal }): Promise<StackSelfHeal>;
  settings(opts?: { signal?: AbortSignal }): Promise<{ sections: Array<{ id: string; label: string }>; settings: StackSetting[] }>;
  applySettings(values: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<{ sections: Array<{ id: string; label: string }>; settings: StackSetting[] }>;
  /** SEARXNG-SET-03: Stack-owned SearXNG settings preview and revert. */
  /** PUT /stack/v1/settings: store values, validated against the Stack's declaration. A setting that needs a restart becomes pending; the rest take effect now. Optional so a test double without it still type-checks. */
  updateSettings?(values: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<{ sections: Array<{ id: string; label: string }>; settings: StackSetting[] }>;
  /** POST /stack/v1/settings/apply with no body: promote every pending value to in effect. */
  promotePendingSettings?(opts?: { signal?: AbortSignal }): Promise<{ sections: Array<{ id: string; label: string }>; settings: StackSetting[] }>;
  searchPreview(opts?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  searchRevert(opts?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  budget(opts?: { signal?: AbortSignal }): Promise<BudgetResponse>;
  fitPlan(body: FitPlanRequest, opts?: { signal?: AbortSignal }): Promise<StackFitPlan>;
  hardware(opts?: { signal?: AbortSignal }): Promise<Record<string, unknown>>;
  /** GET /stack/v1/install-plan: the models this computer should install, by hardware level. */
  installPlan(query?: { vramGb?: number }, opts?: { signal?: AbortSignal }): Promise<StackInstallPlan>;
  /** GET /stack/v1/parts?audience=: every part with its label, description, priority, state and size, in the audience's words. Optional so a test double without it still types. */
  parts?(query: { audience: "adult" | "minor"; category?: string; kind?: "model" | "tool" | "engine" }, opts?: { signal?: AbortSignal }): Promise<StackPartList>;
  /** PUT /stack/v1/parts/choices: the household's order and off list per category (rule E5); the Stack stores no household of its own. */
  setPartChoices?(choices: Record<string, { order: string[]; off: string[] }>, opts?: { signal?: AbortSignal }): Promise<unknown>;
  /** GET /stack/v1/jobs/catalog?audience=: what can be made here, now, and which parts serve each job. */
  jobsCatalog?(audience: "adult" | "minor", opts?: { signal?: AbortSignal }): Promise<StackJobsCatalogRead>;
  /** GET /stack/v1/models/catalog: shipped model pins with verified provenance. */
  updates(opts?: { signal?: AbortSignal }): Promise<StackUpdatesState>;
  checkUpdates(opts?: { signal?: AbortSignal }): Promise<StackUpdatesState>;
  /** POST /stack/v1/updates/engines/{name}/apply - stage, drain, swap and check. */
  applyEngineUpdate(name: string, opts?: { signal?: AbortSignal }): Promise<StackEngineApplyResult>;
  /** POST /stack/v1/updates/engines/{name}/rollback - go back to an installed build. */
  rollbackEngine(name: string, tag: string, opts?: { signal?: AbortSignal }): Promise<StackEngineRollbackResult>;
  /** POST /stack/v1/storage/sweep - prune orphaned blobs past their grace period. */
  sweepStorage(opts?: { signal?: AbortSignal }): Promise<StackStorageSweepResult>;
  /** POST /stack/v1/check - the readiness check, run now. */
  runCheck(opts?: { signal?: AbortSignal }): Promise<StackCheckRun>;
  /** POST /stack/v1/warmup (STACK-WARM-01): load and prime the roles a first chat needs; the Stack also does this on its own at start and after each model install. */
  warmup(opts?: { signal?: AbortSignal }): Promise<{ state: "idle" | "warming" | "ready"; trigger: string | null }>;
  /** GET /stack/v1/warmup: the warm-up state, read only. Polling uses this; a POST starts a new warm-up whenever none is running, so polling it looped a chat prime every 2 s. */
  warmupState(opts?: { signal?: AbortSignal }): Promise<{ state: "idle" | "warming" | "ready"; trigger: string | null }>;
  /** GET /stack/v1/search (STACK-DDGS-01): where the Stack's DuckDuckGo search service listens and whether it is healthy. */
  searchService(opts?: { signal?: AbortSignal }): Promise<{ ddgs: StackSearchServiceStatus }>;
  /** GET /healthz. `version` is the Stack's own release ("0.1.0"); `contract` is the wire contract number Home compares to STACK_CONTRACT_MIN/MAX. */
  healthz(opts?: { signal?: AbortSignal }): Promise<{ ok: boolean; version: string; contract?: number; uptimeSeconds: number }>;
}

export interface StackClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** The header names are in role-reply-headers.schema.json; used exactly.
 * `none` means no engine answered, per that schema. Exported for
 * llm.ts's Stack-routed streaming path (startCompleteStream()), which
 * reads a raw `{ stream, headers }` reply itself rather than going
 * through this file's own chat()/embeddings() JSON helpers. */
export function identityFromHeaders(headers: Headers): EngineIdentity {
  const get = (name: string): string | null => {
    const value = headers.get(name);
    return value && value !== "none" ? value : null;
  };
  const engine = get("x-maipai-engine");
  const [host, build] = engine ? splitEngineHeader(engine) : ["local", null];
  return {
    host: host as "local" | "external" | "stub",
    build,
    model: get("x-maipai-model"),
    healthy: null,
  };
}

// `x-maipai-engine` is "the engine host and build that answered
// (`local b10797`)", so host and build arrive as one string.
function splitEngineHeader(value: string): ["local" | "external", string | null] {
  const space = value.indexOf(" ");
  const host = space === -1 ? value : value.slice(0, space);
  const build = space === -1 ? null : value.slice(space + 1);
  const parsedHost: "local" | "external" = host === "external" ? "external" : "local";
  return [parsedHost, build];
}

function isLoopback(url: string): boolean {
  try {
    return hostLabel(url) === "local";
  } catch {
    return false;
  }
}

/** The spec job carries `paused_for` / `paused_since`. A value the pinned spec does not know (a newer Stack) is dropped before the strict parse, so it reads as not paused instead of failing the job. */
function parseJob(raw: unknown): StackJob {
  if (raw && typeof raw === "object" && "paused_for" in raw && !StackJobSchema.shape.paused_for.safeParse((raw as Record<string, unknown>).paused_for).success) {
    const { paused_for: _unknown, paused_since: _since, ...rest } = raw as Record<string, unknown>;
    return StackJobSchema.parse(rest);
  }
  return StackJobSchema.parse(raw);
}

export function createStackClient(options: StackClientOptions = {}): StackClient {
  const baseUrl = options.baseUrl ?? defaultStackBaseUrl();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const baseFetch = options.fetch ?? stackFetch;
  // QUEUE-HOME: every Stack call says which hub it is (live, dev or test), whatever fetch carries it.
  const doFetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => baseFetch(input, { ...init, headers: withStackCaller(init?.headers) })) as typeof fetch;

  if (!isLoopback(baseUrl)) {
    throw new StackError("unexpected", `Stack baseUrl ${baseUrl} is not loopback; the Stack speaks only on this machine`);
  }
  assertStackUrlAllowed(baseUrl, dataDir);
  const base = baseUrl.replace(/\/$/, "");

  function timeoutError(): Error {
    return new StackError("timeout", "the Stack stopped answering before it finished");
  }

  function wrapFetch(promise: Promise<Response>, ms: number = timeoutMs): Promise<Response> {
    return withTimeout(promise, ms, timeoutError);
  }

  function wrapError(err: unknown): never {
    if (err instanceof StackError) throw err;
    const any = err as { name?: string; message?: string; code?: string | number };
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new StackError("timeout", "the request was aborted");
    }
    const msg = any?.message ?? String(err);
    const code = any?.code;
    if (code === "ECONNREFUSED" || code === "ConnectionRefused" || code === -1 || msg.includes("fetch failed") || msg.includes("socket hang up") || msg.includes("connection refused") || msg.includes("Unable to connect") || msg.includes("ECONNREFUSED")) {
      throw new StackError("unreachable", "the Stack is not running: the socket refused");
    }
    throw new StackError("unexpected", `request to the Stack failed: ${msg}`, { body: msg });
  }

  async function fail(res: Response): Promise<never> {
    let body: unknown;
    let text: string;
    try {
      text = await res.text();
    } catch {
      text = "";
    }
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    const kind = KIND_BY_STATUS[res.status] ?? "unexpected";
    const fb = isFailureBody(body) ? body : undefined;
    const failureMessage = typeof fb?.error === "string" ? fb.error : fb?.error?.message;
    // The coding mode routes refuse with {reason}, not {error}: keep that sentence instead of the HTTP label.
    const bodyReason = typeof (body as { reason?: unknown } | null | undefined)?.reason === "string" ? (body as { reason: string }).reason : undefined;
    const message = failureMessage ?? bodyReason ?? (res.statusText || `the Stack answered ${res.status}`);
    // CHAT-CALM-ERRORS-01b: the body's `state` and the reply's identity
    // headers ride on the error so an admin's details name them.
    const header = (name: string) => {
      const value = res.headers.get(name);
      return value && value !== "none" ? value : undefined;
    };
    const facts = { status: res.status, body: text, state: typeof fb?.state === "string" ? fb.state : undefined, engine: header("x-maipai-engine"), model: header("x-maipai-model"), reason: typeof fb?.reason === "string" ? fb.reason : bodyReason, refusalKind: typeof fb?.kind === "string" ? fb.kind : undefined };
    if (kind === "offline") {
      throw new StackError("offline", message, { ...facts, offline_reason: fb?.offline_reason });
    }
    throw new StackError(kind, message, facts);
  }

  function isFailureBody(value: unknown): value is FailureBody {
    if (typeof value !== "object" || value === null) return false;
    const error = (value as FailureBody).error;
    return typeof error === "string" || (typeof error === "object" && error !== null && typeof error.message === "string");
  }

  function json<T>(res: Response): Promise<T> {
    return res.json() as Promise<T>;
  }

  async function rawJson<T>(res: Response): Promise<{ data: T; identity: EngineIdentity }> {
    const data = (await res.json()) as unknown as T;
    return { data, identity: identityFromHeaders(res.headers) };
  }

  async function call<T>(
    path: string,
    init: RequestInit,
    parse: (res: Response) => T | Promise<T>,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T> {
    let res: Response;
    try {
      res = await wrapFetch(doFetch(base + path, { ...init, signal: opts?.signal }), opts?.timeoutMs ?? timeoutMs);
    } catch (err) {
      wrapError(err);
    }
    if (res.ok) return await parse(res);
    return fail(res);
  }

  function jsonInit(body: unknown): RequestInit {
    return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  }

  function formInit(form: FormData): RequestInit {
    return { method: "POST", body: form };
  }

  return {
    youtubeMusicSearch: (body, opts) => call("/stack/v1/youtube/music/search", jsonInit(body), json<{ items: Array<{ id: string; title: string; artist?: string; album?: string; duration?: string; thumbnails?: unknown; explicit: boolean; artist_id?: string; album_id?: string }> }>, opts),
    youtubeMusicRadio: ({ video_id, ...rest }, opts) => call("/stack/v1/youtube/music/radio", jsonInit({ video: video_id, ...rest }), json<{ items: Array<{ id: string; title: string; artist?: string; album?: string; duration?: string; thumbnails?: unknown; explicit: boolean; artist_id?: string; album_id?: string }>; continuation?: string }>, opts),
    youtubeMusicExplore: (body, opts) => call("/stack/v1/youtube/music/explore", jsonInit(body), json<YouTubeMusicExplore>, opts),
    youtubeMusicGenre: (body, opts) => call("/stack/v1/youtube/music/genre", jsonInit(body), json<{ title: string; songs: YouTubeMusicTrack[] }>, opts),
    youtubeMusicArtist: (body, opts) => call("/stack/v1/youtube/music/artist", jsonInit(body), json<YouTubeMusicArtist>, opts),
    youtubeMusicAlbum: (body, opts) => call("/stack/v1/youtube/music/album", jsonInit(body), json<YouTubeMusicAlbum>, opts),
    privacy: (opts) => call("/stack/v1/privacy", { method: "GET" }, json<{ rows?: Array<{ id?: string }> }>, opts),
    youtubeFeed: (body, opts) => call("/stack/v1/youtube/feed", jsonInit(body), json<{ channel_id: string; channel_title: string; items: Array<{ id: string; title: string; published: string | null; short?: boolean }> }>, opts),
    youtubeSession: (body, opts) => call("/stack/v1/youtube/sessions", jsonInit(body), json<{ session: string; expires_at: string; duration?: number; live: boolean; tracks: unknown[] }>, opts),
    youtubeTranscript: (session, body = {}, opts) => call(`/stack/v1/youtube/sessions/${encodeURIComponent(session)}/transcript`, jsonInit(body), json<{ language: string; source: string; translated_from?: string; cues: Array<{ start_s: number; end_s: number; text: string }> }>, opts),
    youtubeSearch: (body, opts) => call("/stack/v1/youtube/search", jsonInit(body), json<{ items: Array<Record<string, unknown>>; continuation?: string }>, opts),
    youtubeChannel: (body, opts) => call("/stack/v1/youtube/channel", jsonInit(body), json<{ header: Record<string, unknown>; items: Array<Record<string, unknown>>; continuation?: string }>, opts),
    youtubePlaylist: (body, opts) => call("/stack/v1/youtube/playlist", jsonInit(body), json<{ items: Array<Record<string, unknown>>; continuation?: string }>, opts),
    youtubeComments: (body, opts) => call("/stack/v1/youtube/comments", jsonInit(body), json<{ items: Array<Record<string, unknown>>; continuation?: string }>, opts),
    youtubeRelated: (body, opts) => call("/stack/v1/youtube/related", jsonInit(body), json<{ items: Array<Record<string, unknown>>; continuation?: string; altered?: boolean }>, opts),
    youtubeSuggest: (body, opts) => call("/stack/v1/youtube/suggest", jsonInit(body), json<{ suggestions: string[] }>, opts),
    youtubeDiscover: (body, opts) => call("/stack/v1/youtube/discover", jsonInit(body), json<{ items: Array<Record<string, unknown>> }>, opts),
    youtubeImage: (body, opts) => call("/stack/v1/youtube/image", jsonInit(body), async (res) => ({ bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get("content-type") ?? "image/jpeg" }), opts),
    releaseMediaOutput: (jobId, opts) => call(`/stack/v1/media/outputs/${encodeURIComponent(jobId)}`, { method: "DELETE" }, json<{ released: boolean }>, opts),
    audioEvents: (pcm16, sampleRate, opts) => call(`/v1/audio/events?sampleRate=${encodeURIComponent(sampleRate)}`, { method: "POST", headers: { "content-type": "audio/pcm;format=s16le;channels=1" }, body: pcm16 }, rawJson<{ events: Array<{ class: string; score: number }> }>, opts),
    voiceTone: (pcm, sampleRate, opts) => call(`/v1/audio/voice-tone?sampleRate=${encodeURIComponent(sampleRate)}`, { method: "POST", headers: { "content-type": "audio/pcm;format=s16le;channels=1" }, body: new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength) }, rawJson<VoiceTone>, opts),
    disk: (opts) => call("/stack/v1/disk", { method: "GET" }, json<StackDiskReading>, opts),
    declareFolders: (body, opts) => call("/stack/v1/storage/declared-folders", { ...jsonInit(body), method: "PUT" }, json<unknown>, opts),
    diskConfig: (body, opts) => call("/stack/v1/disk/config", { method: "POST", body: JSON.stringify(body) }, json<unknown>, opts),
    installPart: (id, opts) => call(`/stack/v1/components/${encodeURIComponent(id)}/install`, jsonInit({}), json<unknown>, opts),
    tidyPlan: (opts) => call("/stack/v1/components/tidy", { method: "GET" }, json<StackTidyPlan>, opts),
    tidyRun: (dryRun, opts) => call("/stack/v1/components/tidy", jsonInit({ dry_run: dryRun }), json<{ dry_run: boolean; removed: StackTidyItem[]; skipped: StackTidyItem[] }>, opts),
    speakerEmbedding: (form, opts) => call("/v1/audio/speaker-embedding", formInit(form), rawJson<{ model_id: string; dim: number; embedding: number[] }>, opts),
    audioSeparate: (body, opts) => call("/v1/audio/separate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, rawJson<{ model_id: string; sample_rate: number; streams: Array<{ audio_base64: string; score: number | null; share: number }>; ms: number }>, opts),
    videoSplit: (form, opts) => call("/v1/video/split", formInit(form), rawJson<{ frames: Array<{ at_ms: number; jpeg_b64: string }>; audio_wav_b64: string | null; duration_ms: number }>, opts),
    bodyKeypoints: (form, opts) => call("/v1/images/body/keypoints", formInit(form), rawJson<{ people: Array<{ keypoints: Record<string, { x: number; y: number; confidence: number }>; posture: "upright" | "lying" | "unknown" }> }>, opts),
    async chat(request, opts) {
      const stream = request.stream === true;
      if (stream) {
        let res: Response;
        try {
          res = await wrapFetch(doFetch(base + "/v1/chat/completions", { ...jsonInit(request), signal: opts?.signal }), opts?.timeoutMs ?? timeoutMs);
        } catch (err) {
          wrapError(err);
        }
        if (!res.ok) {
          await fail(res);
          throw new Error("unreachable");
        }
        return { stream: res.body!, headers: res.headers };
      }
      return call("/v1/chat/completions", jsonInit(request), rawJson<Record<string, unknown>>, opts);
    },
    async codingWire(path, body, opts) {
      let res: Response;
      try {
        // A cold coding engine takes tens of seconds to load, so the wait for the first byte is longer than the other roles'.
        const init = jsonInit(body);
        res = await withTimeout(doFetch(base + path, { ...init, headers: { ...(init.headers as Record<string, string>), ...(opts?.headers ?? {}) }, signal: opts?.signal }), Math.max(timeoutMs, CODING_FIRST_BYTE_MS), timeoutError);
      } catch (err) {
        wrapError(err);
      }
      return { status: res.status, headers: res.headers, body: res.body };
    },
    async voiceMakeCall(method, path, body, opts) {
      if (!path.startsWith("/v1/voice/")) throw new StackError("unknown", "a voice-making call must go to /v1/voice/");
      try {
        return await wrapFetch(doFetch(base + path, { method, ...(body === undefined ? {} : body instanceof FormData ? { body } : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), signal: opts?.signal }), opts?.timeoutMs ?? TIMEOUTS.stackRequestMs);
      } catch (err) {
        wrapError(err);
      }
    },
    async sandboxCall(method, path, body, opts) {
      if (path !== "/stack/v1/sandboxes" && !path.startsWith("/stack/v1/sandboxes/")) throw new StackError("unknown", "a sandbox call must go to /stack/v1/sandboxes");
      let res: Response;
      try {
        // A machine start waits for its network lock, so the wait is longer than the default; an exec stream is bounded by its caller's signal, not by this timer once headers arrive.
        res = await withTimeout(doFetch(base + path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), signal: opts?.signal }), opts?.timeoutMs ?? STACK_JOB_TIMEOUT_MS, timeoutError);
      } catch (err) {
        wrapError(err);
      }
      return { status: res.status, headers: res.headers, body: res.body };
    },
    codingModels: (opts) => call("/v1/models?role=coding", { method: "GET" }, json<StackCodingModels>, opts),
    roleModels: (opts) => call("/v1/models", { method: "GET" }, json<StackRoleModels>, opts),
    embeddings: (request, opts) => call("/v1/embeddings", jsonInit(request), rawJson<Record<string, unknown>>, opts),
    tokenize: (request, opts) => call("/v1/tokenize", jsonInit(request), rawJson<TokenCountResponse>, opts),
    transcribe: (form, opts) => call("/v1/audio/transcriptions", formInit(form), rawJson<{ text: string; detected_language?: "en" | "es" | "pt" | "und"; language_confidence?: number; text_confidence?: number }>, opts),
    transcriptionJob: (body, opts) => call("/v1/audio/transcriptions/jobs", jsonInit(body), rawJson<{ data: TranscriptionJobData | null; job: string }>, opts),
    endpoint: (form, opts) => call("/v1/audio/endpoint", formInit(form), rawJson<SttEndpointResponse>, opts),
    async speak(form, opts) {
      let res: Response;
      try {
          res = await wrapFetch(doFetch(base + "/v1/audio/speech", { ...formInit(form), signal: opts?.signal }), opts?.timeoutMs);
      } catch (err) {
        wrapError(err);
      }
      if (res.ok) return res;
      await fail(res);
      throw new Error("unreachable");
    },
    async voicePreview(id, opts) {
      let res: Response;
      try {
        // Deliberately no default timeout: the Stack can fetch a 5–8 MB
        // pinned voice before it renders this first preview.
        res = await doFetch(`${base}/stack/v1/voices/${encodeURIComponent(id)}/preview`, { method: "POST", signal: opts?.signal });
      } catch (err) { wrapError(err); }
      if (!res.ok) { await fail(res); throw new Error("unreachable"); }
      if (!/^audio\/(wav|x-wav)(?:;|$)/i.test(res.headers.get("content-type") ?? "")) {
        throw new StackError("unexpected", "the Stack returned a preview that was not a WAV", { status: res.status });
      }
      return res;
    },
    async imageJob(request, opts) {
      let res: Response;
      try {
          res = await wrapFetch(doFetch(base + "/v1/images/generations", { ...jsonInit(request), signal: opts?.signal }));
      } catch (err) {
        wrapError(err);
      }
      if (res.status === 202) {
        const body = await res.json() as { created: number; job: string; data: unknown[] };
        return StackJobSchema.parse({
          id: body.job,
          kind: "image",
          role: "image",
          state: "queued",
          percent: 0,
          completedBytes: 0,
          totalBytes: 0,
          status: "queued",
          position: null,
          input: request,
          result: null,
          reason: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
      if (res.ok) {
        const body = await res.json() as { created: number; job: string; data: unknown[] };
        return StackJobSchema.parse({
          id: body.job,
          kind: "image",
          role: "image",
          state: "done",
          percent: 100,
          completedBytes: 0,
          totalBytes: 0,
          status: "done",
          position: null,
          input: request,
          result: { images: body.data.map((d) => ({ b64_json: (d as { b64_json?: string }).b64_json ?? "" })) },
          reason: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
      await fail(res);
      throw new Error("unreachable");
    },
    imageTools: (opts) => call("/stack/v1/image-tools", { method: "GET" }, async (res) => (await json<{ image_tools: StackImageToolsStatus }>(res)).image_tools, opts),
    talkFramesStatus: (opts) => call("/stack/v1/image-tools", { method: "GET" }, async (res) => (await json<{ talk_frames: StackTalkFramesStatus }>(res)).talk_frames, opts),
    look: (form, opts) => call("/v1/images/looks", formInit(form), (res) => json<unknown>(res), opts),
    faceAttributes: (form, opts) => call("/v1/images/faces/attributes", formInit(form), (res) => json<FaceAttributes>(res), opts),
    handLandmarks: (form, opts) => call("/v1/images/hands/landmarks", formInit(form), (res) => json<unknown>(res), opts),
    placeFingerprint: (form, opts) => call("/v1/images/places/fingerprint", formInit(form), (res) => json<unknown>(res), opts),
    thingFingerprint: (form, opts) => call("/v1/images/things/fingerprint", formInit(form), (res) => json<unknown>(res), opts),
    findObjects: async (form, opts) => {
      try {
        return { state: "ok" as const, ...await call("/v1/images/objects/find", formInit(form), (res) => json<Omit<Extract<StackFindObjectsResult, { state: "ok" }>, "state">>(res), opts) };
      } catch (error) {
        if (error instanceof StackError && (error.status === 404 || error.status === 503)) return { state: "unavailable" as const };
        throw error;
      }
    },
    readPictureText: (form, opts) => call("/v1/images/text/read", formInit(form), (res) => json<unknown>(res), opts),
    imageEdit: (form, opts) => call("/v1/images/edits", formInit(form), async (res) => {
      const body = await json<{ job: string; data: StackImageEditItem[] }>(res);
      const item = res.status === 200 ? body.data?.[0] : undefined;
      return item ? { kind: "done" as const, job: body.job, item } : { kind: "running" as const, job: body.job };
    }, opts),
    talkFrames: (form, opts) => call("/v1/images/talk-frames", formInit(form), async (res) => {
      const body = await json<StackTalkFramesBody>(res);
      return res.status === 200 ? { kind: "done" as const, body } : { kind: "running" as const, job: body.job };
    }, opts),
    talkingHead: (form, opts) => call("/v1/videos/talking-head", formInit(form), async (res) => ({ kind: res.status === 200 ? ("done" as const) : ("running" as const), job: (await json<{ job: string }>(res)).job }), opts),
    talkingHeadClip: (job, opts) => call(`/v1/videos/talking-head/${encodeURIComponent(job)}/clip.mp4`, { method: "GET" }, async (res) => new Uint8Array(await res.arrayBuffer()), opts),
    talkFramePicture: (job, index, opts) => call(`/v1/images/talk-frames/${encodeURIComponent(job)}/${index}`, { method: "GET" }, async (res) => new Uint8Array(await res.arrayBuffer()), opts),
    imageEditResult: (job, opts) => call(`/v1/images/edits/${encodeURIComponent(job)}`, { method: "GET" }, async (res) => new Uint8Array(await res.arrayBuffer()), opts),
    submitJob: (request, opts) => call("/stack/v1/jobs", jsonInit(request), async (res) => parseJob((await json<{ job: unknown }>(res)).job), opts),
    registerWatch: (body, opts) => call("/stack/v1/watches", jsonInit(body), async (res) => StackWatchSchema.parse((await json<{ watch: unknown }>(res)).watch), opts),
    watchStatus: async (feedUrl, opts) => {
      try { return await call(`/stack/v1/watches/status?feedUrl=${encodeURIComponent(feedUrl)}`, { method: "GET" }, async (res) => StackWatchStatusSchema.parse(await json<unknown>(res)), opts); }
      catch (error) { if (error instanceof StackError && error.status === 404) return null; throw error; }
    },
    deleteWatch: async (id, opts) => {
      try { await call(`/stack/v1/watches/${encodeURIComponent(id)}`, { method: "DELETE" }, async () => undefined, opts); }
      catch (error) { if (!(error instanceof StackError && error.status === 404)) throw error; }
    },
    checkWatch: (id, opts) => call(`/stack/v1/watches/${encodeURIComponent(id)}/check`, { method: "POST" }, async () => undefined, opts),
    retryWatchEpisode: (id, guid, opts) => call(`/stack/v1/watches/${encodeURIComponent(id)}/episodes/retry`, jsonInit({ guid, ...(opts?.enclosureUrl ? { enclosureUrl: opts.enclosureUrl } : {}), ...(opts?.title ? { title: opts.title } : {}) }), async () => undefined, { signal: opts?.signal }),
    fetchSegmentSource: (sha256, opts) => call(`/stack/v1/segments/${encodeURIComponent(sha256)}/source`, { method: "GET" }, async (res) => res, { signal: opts?.signal, timeoutMs: opts?.timeoutMs ?? SEGMENT_SOURCE_TIMEOUT_MS }),
    segmentRecord: async (sha256, opts) => {
      try { return (await call(`/stack/v1/segments/${encodeURIComponent(sha256)}`, { method: "GET" }, async (res) => json<{ record?: unknown }>(res), opts)).record ?? null; }
      catch (error) { if (error instanceof StackError && error.status === 404) return null; throw error; }
    },
    segmentTranscript: async (sha256, opts) => {
      try { return (await call(`/stack/v1/segments/${encodeURIComponent(sha256)}/transcript`, { method: "GET" }, async (res) => json<{ segments?: Array<{ start: number; end: number; text: string }> }>(res), opts)).segments ?? null; }
      catch (error) { if (error instanceof StackError && error.status === 404) return null; throw error; }
    },
    watchEvents: async (onEvent, opts) => {
      let res: Response;
      try { res = await doFetch(base + "/stack/v1/events", { method: "GET", headers: { accept: "text/event-stream" }, signal: opts.signal }); }
      catch (err) { if (opts.signal.aborted) return; wrapError(err); }
      if (!res.ok || !res.body) { if (!res.ok) await fail(res); return; }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (!opts.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseChunk(buffer);
          buffer = parsed.rest;
          for (const frame of parsed.frames) { const event = watchEventFrom(frame); if (event) onEvent(event); }
        }
      } catch (err) { if (!opts.signal.aborted) wrapError(err); }
      finally { await reader.cancel().catch(() => undefined); }
    },
    browserEvents: async (onEvent, opts) => {
      let res: Response;
      try { res = await doFetch(base + "/stack/v1/events", { method: "GET", headers: { accept: "text/event-stream" }, signal: opts.signal }); }
      catch (err) { if (opts.signal.aborted) return; wrapError(err); }
      if (!res.ok || !res.body) { if (!res.ok) await fail(res); return; }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (!opts.signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseChunk(buffer);
          buffer = parsed.rest;
          for (const frame of parsed.frames) { const event = browserEventFrom(frame); if (event) onEvent(event); }
        }
      } catch (err) { if (!opts.signal.aborted) wrapError(err); }
      finally { await reader.cancel().catch(() => undefined); }
    },
    correctMediaSegment: (segmentId, status, opts) => call(`/stack/v1/segments/${encodeURIComponent(segmentId)}`, { ...jsonInit({ status, ...(opts?.range ? { start_sec: opts.range.startSec, end_sec: opts.range.endSec, source: "person" } : {}) }), method: "PUT" }, async (res) => json<unknown>(res), opts?.signal ? { signal: opts.signal } : undefined),
    job: (id, opts) => call(`/stack/v1/jobs/${encodeURIComponent(id)}`, { method: "GET" }, async (res) => parseJob((await json<{ job: unknown }>(res)).job), opts),
    jobs: (opts) => call("/stack/v1/jobs", { method: "GET" }, async (res) => { const body = await json<{ jobs: unknown }>(res); return Array.isArray(body.jobs) ? body.jobs.map((job) => parseJob(job)) : []; }, opts),
    cancelJob: (id, opts) => call(`/stack/v1/jobs/${encodeURIComponent(id)}`, { method: "DELETE" }, async (res) => parseJob((await json<{ job: unknown }>(res)).job), opts),
    roles: (opts) => call("/stack/v1/roles", { method: "GET" }, json<RolesListResponse>, opts),
    engines: (opts) => call("/stack/v1/engines", { method: "GET" }, json<EnginesListResponse>, opts),
    voices: (opts) => call("/stack/v1/voices", { method: "GET" }, async (res) => {
      const body = await json<{ voices: unknown[] }>(res);
      if (!Array.isArray(body.voices)) throw new Error("the Stack returned an invalid voices list");
      let skipped = 0;
      const voices: StackVoice[] = [];
      for (const row of body.voices) {
        const parsed = StackVoiceSchema.safeParse(row);
        if (parsed.success) voices.push(parsed.data);
        else skipped++;
      }
      if (skipped) console.warn(`the Stack voices list contained ${skipped} row(s) without a usable id`);
      return voices;
    }, opts),
    engineAction: (name, action, opts) =>
      call(`/stack/v1/engines/${encodeURIComponent(name)}/${action}`, { method: "POST" }, json<Record<string, unknown>>, opts),
    removeEngineBuild: (name, tag, opts) => call(`/stack/v1/engines/${encodeURIComponent(name)}/builds/${encodeURIComponent(tag)}`, { method: "DELETE" }, json<{ ok: true }>, opts),
    models: (opts) => call("/stack/v1/models", { method: "GET" }, json<Record<string, unknown>>, opts),
    parts: (query, opts) => call(`/stack/v1/parts?${new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string")).toString()}`, { method: "GET" }, json<StackPartList>, opts),
    setPartChoices: (choices, opts) => call("/stack/v1/parts/choices", { ...jsonInit(choices), method: "PUT" }, json<unknown>, opts),
    jobsCatalog: (audience, opts) => call(`/stack/v1/jobs/catalog?audience=${audience}`, { method: "GET" }, json<StackJobsCatalogRead>, opts),
    modelCatalog: (opts) => call("/stack/v1/models/catalog", { method: "GET" }, json<Record<string, unknown>>, opts),
    pullModel: (body, opts) => call("/stack/v1/models", jsonInit(body), json<Record<string, unknown>>, opts),
    inspectModel: (body, opts) => call("/stack/v1/models/inspect", jsonInit(body), json<Record<string, unknown>>, opts),
    modelAction: (id, action, opts) => call(`/stack/v1/models/${encodeURIComponent(id)}/actions`, jsonInit({ action }), json<Record<string, unknown>>, opts),
    health: (opts) => call("/stack/v1/health", { method: "GET" }, json<{ health: HealthItem[] }>, opts),
    capabilities: (opts) => call("/stack/v1/capabilities", { method: "GET" }, json<StackCapabilities>, opts),
    reclaimList: (opts) => call("/stack/v1/memory/reclaim", { method: "GET" }, json<StackReclaimList>, opts),
    reclaimRun: (opts) => call("/stack/v1/memory/reclaim", { method: "POST" }, json<StackReclaimResult>, opts),
    memory: (opts) => call("/stack/v1/memory", { method: "GET" }, json<{ ledger?: StackMemoryLedger; watchdog?: StackMemoryWatchdog; dev_load?: StackDevLoad; reduced_chat?: boolean; max_window?: StackMaxWindow }>, opts),
    async setReducedChat(on, opts) {
      try {
        // 200 {ok:true, swap_ms, reduced} and 202 {ok:false, waiting:true, reduced} both come back as success statuses.
        const body = await call("/stack/v1/tiers/reduced", jsonInit({ on }), json<{ ok?: boolean; waiting?: boolean; reduced?: boolean; swap_ms?: number }>, opts);
        if (body.waiting === true) return { state: "waiting", reduced: body.reduced === true };
        return { state: "ok", reduced: body.reduced === true, ...(typeof body.swap_ms === "number" ? { swapMs: body.swap_ms } : {}) };
      } catch (err) {
        if (err instanceof StackError && err.status === 404) return { state: "unsupported" };
        if (err instanceof StackError && (err.status === 409 || err.status === 503)) return { state: "refused", reason: err.reason ?? err.message };
        throw err;
      }
    },
    memoryDaily: (days, opts) => call(`/stack/v1/memory/daily?days=${days}`, { method: "GET" }, json<{ days: StackDailyResources[] }>, opts),
    mediaRoots: (opts) => call("/stack/v1/media", { method: "GET" }, async (res) => {
      const body = await json<{ media?: { roots?: { read?: unknown; write?: unknown } } }>(res);
      return { read: Array.isArray(body.media?.roots?.read) ? body.media!.roots!.read as string[] : [], write: Array.isArray(body.media?.roots?.write) ? body.media!.roots!.write as string[] : [] };
    }, opts),
    setMediaRoots: (roots, opts) => call("/stack/v1/media/roots", { ...jsonInit(roots), method: "PUT" }, async (res) => (await json<{ roots: { read: string[]; write: string[] } }>(res)).roots, opts),
    requestSelfHealRestart: (role, reason, opts) => call("/stack/v1/engines/self-heal/restart", jsonInit({ role, reason }), json<{ accepted: boolean; why: string | null }>, opts),
    gpuHealth: (opts) => call("/stack/v1/engines/gpu-health", { method: "GET" }, json<{ ok: boolean; reason: string | null }>, opts),
    selfHeal: (opts) => call("/stack/v1/engines/self-heal", { method: "GET" }, json<StackSelfHeal>, opts),
    healthFix: (code, opts) => call(`/stack/v1/health/${encodeURIComponent(code)}/fix`, { method: "POST" }, json<Record<string, unknown>>, opts),
    settings: (opts) => call("/stack/v1/settings", { method: "GET" }, json<{ sections: Array<{ id: string; label: string }>; settings: StackSetting[] }>, opts),
    applySettings: async (values, opts) => {
      // Settings are stored by PUT /settings. The apply endpoint has no
      // body; it only promotes pending values. Keep this one helper for
      // callers that need a setting to take effect now, while avoiding
      // promoting unrelated pending changes staged by an admin.
      const stored = await call("/stack/v1/settings", { ...jsonInit(values), method: "PUT" }, json<{ sections: Array<{ id: string; label: string }>; settings: StackSetting[] }>, opts);
      const keys = new Set(Object.keys(values));
      const pending = stored.settings.filter((setting) => setting.pending !== null && setting.pending !== undefined);
      if (pending.length > 0 && pending.every((setting) => keys.has(setting.key))) {
        return call("/stack/v1/settings/apply", { method: "POST" }, json<{ sections: Array<{ id: string; label: string }>; settings: StackSetting[] }>, opts);
      }
      return stored;
    },
    updateSettings: (values, opts) => call("/stack/v1/settings", { ...jsonInit(values), method: "PUT" }, json<{ sections: Array<{ id: string; label: string }>; settings: StackSetting[] }>, opts),
    promotePendingSettings: (opts) => call("/stack/v1/settings/apply", { method: "POST" }, json<{ sections: Array<{ id: string; label: string }>; settings: StackSetting[] }>, opts),
    searchPreview: (opts) => call("/stack/v1/search/preview", { method: "GET" }, json<Record<string, unknown>>, opts),
    searchRevert: (opts) => call("/stack/v1/search/revert", { method: "POST" }, json<Record<string, unknown>>, opts),
    budget: (opts) => call("/stack/v1/hardware/budget", { method: "GET" }, json<BudgetResponse>, opts),
    fitPlan: (body, opts) => call("/stack/v1/fit-plan", jsonInit(body), json<StackFitPlan>, opts),
    installPlan: (query, opts) => call(`/stack/v1/install-plan${query?.vramGb ? `?vram_gb=${encodeURIComponent(String(query.vramGb))}` : ""}`, { method: "GET" }, json<StackInstallPlan>, opts),
    hardware: (opts) => call("/stack/v1/hardware", { method: "GET" }, json<Record<string, unknown>>, opts),
    updates: (opts) => call("/stack/v1/updates", { method: "GET" }, json<StackUpdatesState>, opts),
    checkUpdates: (opts) => call("/stack/v1/updates/check", { method: "POST" }, json<StackUpdatesState>, opts),
    applyEngineUpdate: (name, opts) => call(`/stack/v1/updates/engines/${encodeURIComponent(name)}/apply`, { method: "POST" }, json<StackEngineApplyResult>, opts),
    rollbackEngine: (name, tag, opts) => call(`/stack/v1/updates/engines/${encodeURIComponent(name)}/rollback`, jsonInit({ tag }), json<StackEngineRollbackResult>, opts),
    sweepStorage: (opts) => call("/stack/v1/storage/sweep", { method: "POST" }, json<StackStorageSweepResult>, opts),
    warmup: (opts) => call("/stack/v1/warmup", { method: "POST" }, json<{ state: "idle" | "warming" | "ready"; trigger: string | null }>, opts),
    warmupState: (opts) => call("/stack/v1/warmup", { method: "GET" }, json<{ state: "idle" | "warming" | "ready"; trigger: string | null }>, opts),
    runCheck: (opts) => call("/stack/v1/check", { method: "POST" }, json<StackCheckRun>, opts),
    searchService: (opts) => call("/stack/v1/search", { method: "GET" }, json<{ ddgs: StackSearchServiceStatus }>, opts),
    healthz: (opts) => call("/healthz", { method: "GET" }, json<{ ok: boolean; version: string; contract?: number; uptimeSeconds: number }>, opts),
  };
}
