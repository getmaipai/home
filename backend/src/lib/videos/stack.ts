// VIDEO-GEN-05: Home's calls to the Stack's video engine (docs/design/video-generation-2026-10-17.md, section 12,
// and the Stack's own routes under /v1/videos and /stack/v1/video). One module, loopback only (the Stack's URL
// setting already guarantees it). The prompt and the reference picture travel in bodies and are never logged or
// put in an error message (rule 6a). A test replaces `fetch` with `__setVideosFetchForTests`.
import { makingStateOf, plainMakingLine } from "@/lib/pictures/plainLine";
import type { AnyBaseId, Media } from "@/lib/loras/baseFamilies";
import { forgetMediaRefusal, rememberMediaRefusal } from "@/lib/stackEngine";
import { createStackHttp } from "@/lib/stack/http";
import type { StackLiveFields } from "@/lib/genLive";
import type { FullView } from "@/lib/stack/fullView";
import type { StackMakeClipRequest, StackMakeRefusalRead, StackMakeResultRead } from "@/lib/stack/makeShape";
import type { z } from "zod";
import { StackRenderBrief } from "@maipai/spec/stack/ts/stack-make.js";
import sharp from "sharp";
import { INGREDIENTS_FAILURE_COPY } from "@/lib/failureCopy";

export type StackVideoState = "queued" | "running" | "done" | "failed" | "cancelled";

export interface StackClip {
  url?: string;
  poster_url?: string;
  content_type?: string;
  width?: number;
  height?: number;
  frames?: number;
  fps?: number;
  seconds?: number;
  seed?: number;
  model?: string;
  mode?: string;
  lora_ids?: string[];
  /** VIDEO-LTX-01: which model made it, and whether it has a sound track the model made (absent on an older Stack: Quick, silent). */
  quality?: "quick" | "detailed" | "ltx25" | "ltx25max";
  audio?: boolean;
  ms?: number;
  bytes?: number;
  poster_bytes?: number;
}

export interface StackVideoJob extends StackLiveFields {
  job: string;
  state: StackVideoState;
  phase: string | null;
  progress: number;
  phase_progress: number | null;
  position: number | null;
  error: string | null;
  code: string | null;
  data: StackClip[];
}

/** VIDEO-LTX-01: one of the Stack's two video models, as `GET /stack/v1/video` reports it (absent on an older Stack). */
export interface StackVideoQuality {
  id: string;
  installed: boolean;
  available: boolean;
  audio: boolean;
  limits: Record<string, number | string>;
  memory: { fits: boolean; reason: string | null; peak_gb: number };
  install: { models: Array<{ id: string; approx_bytes: number; installed: boolean }>; remaining_bytes: number; download_bytes: number };
  licence: { id: string; name: string; url: string } | null;
  lora_base_model: string;
  /** A picture can start a clip of this model. Absent on a Stack older than 2026-10-17, which keeps Detailed to words (VIDEO-LTX-02). */
  image_to_video?: boolean;
}

/** VIDEO-TIERS-01: one size LTX-2.5 runs at, as `qualities.ltx25.profiles[]` reports it (true output size, memory in GB). */
export interface StackLtx25Profile {
  name: "standard" | "boost" | "max";
  size: string;
  width: number;
  height: number;
  max_seconds: number;
  max_frames?: number;
  peak_gb?: number;
  /** What the Stack reserves to admit a clip (Max only). */
  admit_gb?: number;
  short_peak_gb?: number;
}
export interface StackH3Quality {
  id: string; installed: boolean; available: boolean; ready: boolean; audio: boolean;
  image_to_video: boolean; end_image: boolean; video_to_video: false;
  reference_pictures: boolean; reference_videos: boolean; reference_audio: boolean;
  memory: { fits: boolean; reason: string | null; peak_gb: number };
  limits: Record<string, number | string>; loras: { supported: boolean };
  licence: { id: string; name: string; url: string } | null;
}

/** VIDEO-TIERS-01: LTX-2.5 (sound, adults only), as `GET /stack/v1/video` reports it. Absent on a Stack that does not serve it. */
export interface StackLtx25Quality {
  /** The Stack can take an LTX-2.5 job now (installed, available and its runtime environment in place). */
  ready: boolean;
  installed?: boolean;
  available?: boolean;
  environment?: unknown;
  limits?: Record<string, number | string>;
  /** VIDEO-INPUTS-01: a first picture can start a clip of this model, and a second picture can end it. Absent or false on a Stack older than 2026-11-02: words only. */
  image_to_video?: boolean;
  end_image?: boolean;
  /** REFVIDEO-01: the Ingredients adapter (reference sheets) is installed. Absent on a Stack that does not report it: Home then asks and maps the Stack's 409 `ic_lora_missing`. */
  ingredients?: boolean;
  profiles?: StackLtx25Profile[];
  /** VIDEO-LORA-05 (Stack): LoRA support on this model. Absent or `supported` false on a Stack that lacks it: Home sends no LoRA to it. */
  loras?: { supported: boolean; max?: number; mode?: "fused" | "unfused"; negative_prompt?: "none" | "nag" };
  /** The pieces to download (LTX25-MAX-01 reports them; `download_bytes` is the whole pack). */
  install?: { download_bytes?: number; remaining_bytes?: number };
  licence?: { id: string; name: string; url: string; accepted_at?: string | null } | null;
}

export interface StackVideoStatus {
  state: "unsupported" | "off" | "not-installed" | "needs-setup" | "building" | "idle" | "running";
  phase: string | null;
  available: boolean;
  code: string | null;
  reason: string | null;
  tier: string;
  memory?: { fits: boolean; reason: string | null; peak_gb: number };
  model?: { id: string; installed: boolean };
  limits: Record<string, number | string>;
  loras_supported: boolean;
  lora_count: number;
  audio: boolean;
  reference_images?: { generated: boolean; uploaded: boolean; reason: string };
  /** VIDEO-LTX-01: the two models. An older Stack has none: Quick only, from the fields above. */
  qualities?: { quick: StackVideoQuality; detailed: StackVideoQuality; ltx25?: StackLtx25Quality; /** LTX25-MAX-01: the Max profile, the same shape as `ltx25` with one `max` profile; absent on a Stack that lacks it. */ ltx25max?: StackLtx25Quality & { extend?: boolean; retake?: boolean; extend_seconds?: { min: number; max: number }; retake_from_seconds?: { min: number; max: number } }; h3?: StackH3Quality };
}

export interface StackVideoLora {
  id: string;
  name: string;
  file?: string;
  sha256: string;
  bytes: number;
  rank?: number;
  base_model: string;
  licence: string;
  licence_class?: "free" | "acknowledged";
  source_url: string | null;
  classification: "all-ages" | "adult-only";
  classification_note?: string | null;
  strength_default: number;
  trigger_words: string[];
  added_by?: string | null;
  added_at: string;
  /** LTXD-18B: the bench result of an `ltx-2.3` file on `ltx-2.5` (null: not tested), and the Stack's derived "would run untested". Absent on an older Stack. */
  tested_on_25?: "tested" | "no_effect" | null;
  untested_on_25?: boolean;
}

/** LTXD-18B: a plain note the Stack returns with a clip that uses an `ltx-2.3` style on `ltx-2.5` (codes `untested_on_25`, `tested_on_25`). */
export interface StackLoraWarning { id: string; code: string; message: string }

export interface VideoBody {
  prompt: string;
  /** Sent only to the generic door, never the old one. */
  brief_render?: { render: z.infer<typeof StackRenderBrief>; sound?: string };
  /** VF-ROUTE-01: the cast's own picture as the clip's `identity` input (base64 png). Sent only to the generic make door; the old door never sees it (releaseVideo). */
  identity_image?: string;
  /** Whether the old door may start from the identity picture as a plain start picture (the Stack reported it can), for a clip the generic door cannot take. */
  identity_legacy_start?: boolean;
  /** VF-ROUTE-01 follow-up: this clip is a film shot. The generic door sends `operation: clip_film_shot` with the shot's look paragraph and spoken line; the Stack, never Home, picks the recipe (full HD at Max when this computer can hold it, else the next one down), so there is no size. `take_of` is the Stack job id of the first take when this is another take of the shot. The old door never sees any of it. */
  film_shot?: { look?: string; sound?: string; dialogue?: Array<{ speaker: string; text: string }>; take_of?: string };
  /** VF-ROUTE-DERIVE-01: `image` is the first picture Home derived after the Stack's `needs_start_picture`; the resend says so (intent `derived_start`). */
  derived_start?: boolean;
  /** VF-TAKES-01: this clip is another take of the first take's Stack job (same route and recipe, a new seed). Sent only to the generic door, never the old one. */
  take_of?: string;
  negative_prompt?: string;
  size?: string;
  seconds?: number;
  seed?: number;
  image?: string;
  image_source?: "generated" | "uploaded";
  /** VIDEO-INPUTS-01: a last picture for an LTX-2.5 clip (needs `image`; the Stack refuses it on Quick and Detailed). Sent only when `qualities.<model>.end_image` is true. */
  end_image?: string;
  loras?: Array<{ id: string; strength: number; sha256?: string }>;
  /** LTX25-EDIT-01: extend or retake an existing Max clip by its Stack-readable absolute path. */
  source_video?: string;
  extend_seconds?: number;
  retake_from_seconds?: number;
  audience: "all-ages" | "adult";
  /** The video model, when the caller picks one: `ltx25-q8` is LTX-2.5 with sound (adults only), `ltx25-max` is Max, and left out is Quick; a teen or child is always sent Quick. */
  model?: string;
  /** TIER-HOME-04: the level the job runs at, from the slot (`lib/videos/slotBody.ts`); left out at Standard. */
  tier?: "boost" | "max";
  /** How long chat must be quiet before the job resumes (the Stack's minimum is 20) and the longest the job waits for that before it shrinks chat's window and starts anyway (0 starts at once). Left out, the household's resource settings apply. */
  quiet_seconds?: number;
  quiet_max_wait_seconds?: number | null;
  timeout_ms: number;
}

/** A refusal or failure the Stack answered with. `message` is the Stack's plain sentence (it says what to do); `code` is its machine code. */
export class StackVideoError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly job?: string) {
    super(message);
    this.name = "StackVideoError";
  }
}

const stack = createStackHttp({
  makeError: (status, code, message, job) => new StackVideoError(status, code, message, job),
  noStackMessage: "Videos are not set up on this computer yet. Ask an admin.",
  unreachableMessage: "Videos are not ready yet. Try again in a few minutes.",
});
/** Test seam: a function that answers the Stack's video routes. */
export const __setVideosFetchForTests = stack.__setFetchForTests;
const request = stack.request;

function failure(res: Response): Promise<never> {
  return stack.failure(res, {
    fallback: "Videos could not be made right now. Try again in a few minutes.",
    describe: (code, text) => plainMakingLine("video", code, text),
    // ENGINE-STATUS-MEDIA-01: a refusal that is a state Home can show in advance is remembered for the health row.
    onFailure: (code, message) => { const state = makingStateOf(code); if (state === "memory" || state === "restarting") rememberMediaRefusal("video", state, code!, message); },
  });
}

/** The longest side a start or end picture keeps, and the most bytes it may weigh, before Home fits it for the Stack (which refuses a file over 20 MB). */
export const START_PICTURE_MAX_SIDE = 2560;
export const START_PICTURE_MAX_BYTES = 8 * 1024 * 1024;

/** True when a base64 picture weighs more than Home sends as it is (decided from its length alone, so a normal picture costs nothing). */
export const pictureNeedsFit = (base64: string | undefined): boolean => base64 !== undefined && Math.floor(base64.length * 0.75) > START_PICTURE_MAX_BYTES;

/**
 * Any picture can start or end a clip: a huge photo is shrunk (its rotation applied) so the Stack never refuses it for weight, and a picture that is
 * already small enough, in a format the Stack reads, goes through byte for byte. The Stack fits the picture to the clip's size itself, and nothing here
 * touches the clip's length. A file sharp cannot read goes through unchanged, so the Stack's own plain line says what is wrong.
 */
export async function fitPictureForStack(base64: string): Promise<string> {
  try {
    const bytes = Buffer.from(base64, "base64");
    const meta = await sharp(bytes).metadata();
    const longest = Math.max(meta.width ?? 0, meta.height ?? 0);
    const readable = meta.format === "png" || meta.format === "jpeg" || meta.format === "webp";
    if (readable && bytes.length <= START_PICTURE_MAX_BYTES && longest <= START_PICTURE_MAX_SIDE && (meta.orientation ?? 1) === 1) return base64;
    const fit = await sharp(bytes).rotate().resize({ width: START_PICTURE_MAX_SIDE, height: START_PICTURE_MAX_SIDE, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
    return fit.toString("base64");
  } catch { return base64; }
}

/**
 * VF-DOOR-01: POST /stack/v1/jobs/make for a `clip`, the generic door. The Stack plans it (the part, the pixel size of the shape at the level) and hands it
 * to the same runner as the old door, so the job id is the one `getVideoJob` polls. A refusal of the planner (`code` and `line`) is returned, not thrown:
 * the caller decides what to try next. Any other non-success answer is the Stack's own failure, thrown as the old door's are (queue_full, no_memory ...).
 */
export async function makeClip(body: StackMakeClipRequest): Promise<{ ok: true; job: string; part: string | null; routeReason: string | null } | { ok: false; refusal: StackMakeRefusalRead }> {
  const res = await request("/stack/v1/jobs/make", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), timeoutMs: 60_000 });
  if (res.status === 200 || res.status === 202) {
    const result = await res.json() as Partial<StackMakeResultRead>;
    if (!result.id) throw new StackVideoError(502, "bad_reply", "That did not work. Try again.");
    forgetMediaRefusal("video");
    const reason = (result.made_with as { route_reason?: unknown } | undefined)?.route_reason;
    return { ok: true, job: result.id, part: result.made_with?.part ?? null, routeReason: typeof reason === "string" && reason.trim() ? reason.trim().slice(0, 300) : null };
  }
  // A typed refusal (code and line) is a 409, or a 422 for `needs_start_picture` (spec-v0.1.448); a 422 without a code is the engine's validation and is thrown below.
  if (res.status === 409 || res.status === 422) {
    const refusal = await res.clone().json().catch(() => null) as StackMakeRefusalRead | null;
    if (refusal && typeof refusal.code === "string" && typeof refusal.line === "string") return { ok: false, refusal };
  }
  return failure(res);
}

/**
 * VF-DOOR-01 and VF-TAKES-01: what the adult list's catalog says about the clip job: whether a part serves it now (null when the catalog cannot be read: that
 * decides nothing) and the request keys its strict make door accepts (`request_fields`, spec-v0.1.450; absent on a Stack built before it, which is that
 * Stack's old contract). Read through this module's own connection.
 */
export async function clipCatalog(): Promise<{ available: boolean | null; fields: ReadonlySet<string> | null; sizes: Record<string, Record<string, { width: number; height: number }>> }> {
  try {
    const res = await request("/stack/v1/jobs/catalog?audience=adult", { method: "GET", timeoutMs: 5_000 });
    if (!res.ok) { await res.arrayBuffer().catch(() => undefined); return { available: null, fields: null, sizes: {} }; }
    const catalog = await res.json() as { jobs?: Array<{ job?: string; available?: boolean; request_fields?: unknown; limits?: { shapes?: unknown } }> };
    if (!catalog || !Array.isArray(catalog.jobs)) return { available: null, fields: null, sizes: {} };
    const clip = catalog.jobs.find((item) => item.job === "clip");
    const fields = clip && Array.isArray(clip.request_fields) ? new Set(clip.request_fields.filter((key): key is string => typeof key === "string")) : null;
    const sizes: Record<string, Record<string, { width: number; height: number }>> = {};
    const shapes = clip?.limits?.shapes;
    if (shapes && typeof shapes === "object") for (const [shape, levels] of Object.entries(shapes as Record<string, unknown>)) {
      if (!levels || typeof levels !== "object") continue;
      for (const [level, size] of Object.entries(levels as Record<string, unknown>)) {
        const { width, height } = (size ?? {}) as { width?: unknown; height?: unknown };
        if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0) (sizes[shape] ??= {})[level] = { width, height };
      }
    }
    return { available: clip?.available === true, fields, sizes };
  } catch { return { available: null, fields: null, sizes: {} }; }
}

/** VF-MINOR-RECIPE-01 (shadow): the ratings the Stack's minor list serves a clip at (`minor_ratings` on the clip entry of `catalog?audience=minor`), or null when the entry is absent (no part serves a minor's clip: the real answer until the speech check ships). */
export async function minorClipRatings(): Promise<string[] | null> {
  try {
    const res = await request("/stack/v1/jobs/catalog?audience=minor", { method: "GET", timeoutMs: 5_000 });
    if (!res.ok) { await res.arrayBuffer().catch(() => undefined); return null; }
    const catalog = await res.json() as { jobs?: Array<{ job?: string; available?: boolean; minor_ratings?: unknown }> };
    const clip = catalog?.jobs?.find((item) => item.job === "clip");
    return clip && clip.available !== false && Array.isArray(clip.minor_ratings) ? clip.minor_ratings.filter((rating): rating is string => typeof rating === "string") : null;
  } catch { return null; }
}

/** VF-DOOR-01: whether the adult list's catalog shows a part serving the clip job now; null when the catalog cannot be read (that decides nothing). */
export async function clipJobAvailable(): Promise<boolean | null> { return (await clipCatalog()).available; }

/** VF-RECEIPT-01: the receipt the Stack wrote for a finished clip (the job owner's record; never logged), or null when there is none or it cannot be read. */
export async function fetchClipReceipt(job: string, view?: FullView): Promise<Record<string, unknown> | null> {
  try {
    const res = await request(`/v1/videos/generations/${encodeURIComponent(job)}/receipt.json`, { method: "GET", timeoutMs: 10_000 }, view);
    if (!res.ok) { await res.arrayBuffer().catch(() => undefined); return null; }
    const body = await res.json() as unknown;
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch { return null; }
}

/** Starts a clip and returns the job id at once (`timeout_ms` 1: the Stack answers 202 with the job; a clip takes over two minutes). */
export async function submitVideo(body: VideoBody): Promise<{ job: string; done: StackClip[] | null; warnings: StackLoraWarning[] }> {
  // Only a picture the Stack would refuse for weight is touched; every other picture, whatever its size, shape or rotation, goes as it is (the Stack fits it to the clip itself).
  const fitted: VideoBody = !pictureNeedsFit(body.image) && !pictureNeedsFit(body.end_image) ? body
    : { ...body, ...(body.image ? { image: await fitPictureForStack(body.image) } : {}), ...(body.end_image ? { end_image: await fitPictureForStack(body.end_image) } : {}) };
  const res = await request("/v1/videos/generations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fitted), timeoutMs: 60_000 });
  if (res.status === 202 || res.status === 200) {
    forgetMediaRefusal("video");
    const parsed = await res.json() as { job?: string; data?: StackClip[]; lora_warnings?: unknown };
    if (!parsed.job) throw new StackVideoError(502, "bad_reply", "That did not work. Try again.");
    const warnings = Array.isArray(parsed.lora_warnings) ? parsed.lora_warnings.filter((w): w is StackLoraWarning => !!w && typeof (w as StackLoraWarning).message === "string" && (w as StackLoraWarning).message !== "").map((w) => ({ id: String(w.id), code: String(w.code), message: w.message })) : [];
    return { warnings, job: parsed.job, done: res.status === 200 && Array.isArray(parsed.data) && parsed.data.length > 0 ? parsed.data : null };
  }
  return failure(res);
}

export async function submitVideoRestyle(body: { model: "ltx25-max"; source: string; lora: string; strength: number; prompt: string; seed?: number; conditioning?: "source" | "edges" }): Promise<{ job: string; done: StackClip[] | null }> {
  const res = await request("/v1/videos/restyle", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), timeoutMs: 60_000 });
  if (res.status === 200 || res.status === 202) {
    const parsed = await res.json() as { job?: string; data?: StackClip[] };
    if (!parsed.job) throw new StackVideoError(502, "bad_reply", "That did not work. Try again.");
    return { job: parsed.job, done: res.status === 200 && Array.isArray(parsed.data) ? parsed.data : null };
  }
  let payload: { code?: string; error?: string; job?: string } = {};
  try { payload = await res.json() as typeof payload; } catch { /* use the stable fallback */ }
  throw new StackVideoError(res.status, payload.code ?? "restyle_failed", payload.error ?? "The clip could not be restyled. Try again.", payload.job);
}

/** REFVIDEO-01: a video from one or two reference sheets (LTX 2.5 Ingredients adapter, Max only). `POST /v1/videos/ingredients`, multipart: `sheet` (1 or 2 PNGs, 768x448),
 * `prompt`, `seconds` (4 to 8), optional `seed`, `audience`, `timeout_ms`. Answers like restyle (202 with a job, or 200 with the finished clip). A refusal keeps the Stack's code; the
 * missing adapter (409 `ic_lora_missing`) gets Home's own plain sentence, never the raw one. */
export async function submitVideoIngredients(form: FormData): Promise<{ job: string; done: StackClip[] | null }> {
  const res = await request("/v1/videos/ingredients", { method: "POST", body: form, timeoutMs: 60_000 });
  if (res.status === 200 || res.status === 202) {
    const parsed = await res.json() as { job?: string; data?: StackClip[] };
    if (!parsed.job) throw new StackVideoError(502, "bad_reply", "That did not work. Try again.");
    return { job: parsed.job, done: res.status === 200 && Array.isArray(parsed.data) ? parsed.data : null };
  }
  let payload: { code?: string; error?: string; job?: string } = {};
  try { payload = await res.json() as typeof payload; } catch { /* use the stable fallback */ }
  const code = payload.code ?? "ingredients_failed";
  const known = Object.prototype.hasOwnProperty.call(INGREDIENTS_FAILURE_COPY, code) ? INGREDIENTS_FAILURE_COPY[code as keyof typeof INGREDIENTS_FAILURE_COPY] : null;
  throw new StackVideoError(res.status, code, known ?? (res.status === 400 && payload.error ? payload.error : "The video could not be made from those pictures. Try again, or use different pictures."), payload.job);
}

/** Asks the Stack to prepare an mp4 for messaging apps (a silent AAC track, a title, at most 20 MB). The title (from the prompt) travels in a header, percent-encoded, never in the URL. Nothing is kept on the Stack. */
export async function convertForMessages(bytes: Uint8Array, title: string): Promise<Uint8Array> {
  const res = await request("/v1/videos/messages", { method: "POST", headers: { "content-type": "video/mp4", "x-title": encodeURIComponent(title) }, body: new Blob([bytes as unknown as ArrayBuffer], { type: "video/mp4" }), timeoutMs: 120_000 });
  if (!res.ok) return failure(res);
  return new Uint8Array(await res.arrayBuffer());
}

/** Asks the Stack for a short animated GIF or WebP copy. Nothing is kept on the Stack. */
export async function convertAnimated(bytes: Uint8Array, format: "gif" | "webp", opts: { width?: number; fps?: number; seconds?: number } = {}): Promise<Uint8Array> {
  const query = new URLSearchParams({ format });
  if (opts.width !== undefined) query.set("width", String(opts.width));
  if (opts.fps !== undefined) query.set("fps", String(opts.fps));
  if (opts.seconds !== undefined) query.set("seconds", String(opts.seconds));
  const res = await request(`/v1/videos/animated?${query.toString()}`, { method: "POST", headers: { "content-type": "video/mp4" }, body: new Blob([bytes as unknown as ArrayBuffer], { type: "video/mp4" }), timeoutMs: 180_000 });
  if (!res.ok) {
    try {
      const payload = await res.json() as { code?: unknown; error?: unknown };
      if (payload.code === "format_unavailable") throw new StackVideoError(res.status, "format_unavailable", format === "webp" ? "Animated WebP is unavailable on this computer. Save as GIF or MP4 instead." : "Animated GIF is unavailable on this computer. Save as WebP or MP4 instead.");
      throw new StackVideoError(res.status, typeof payload.code === "string" ? payload.code : `http_${res.status}`, typeof payload.error === "string" ? payload.error : "The clip could not be saved as an animation. Try again.");
    } catch (error) {
      if (error instanceof StackVideoError) throw error;
      throw new StackVideoError(res.status, `http_${res.status}`, "The clip could not be saved as an animation. Try again.");
    }
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function getVideoJob(job: string, view?: FullView): Promise<StackVideoJob> {
  const res = await request(`/v1/videos/generations/${encodeURIComponent(job)}`, { method: "GET" }, view);
  if (!res.ok) return failure(res);
  const body = await res.json() as Partial<StackVideoJob>;
  return {
    job: body.job ?? job,
    state: body.state ?? "running",
    phase: body.phase ?? null,
    progress: typeof body.progress === "number" ? body.progress : 0,
    phase_progress: body.phase_progress ?? null,
    position: body.position ?? null,
    error: typeof body.error === "string" ? plainMakingLine("video", typeof body.code === "string" ? body.code : null, body.error) : null,
    code: body.code ?? null,
    data: Array.isArray(body.data) ? body.data : [],
    progress_fraction: body.progress_fraction ?? null, stage: body.stage ?? null, stage_label: body.stage_label ?? null, step: body.step ?? null, steps: body.steps ?? null,
    eta_seconds: body.eta_seconds ?? null, preview_url: body.preview_url ?? null, preview_step: body.preview_step ?? null,
  };
}

/** The first-frame preview JPEG of a running clip (GENPREVIEW-01). */
export async function fetchVideoPreview(job: string, view?: FullView): Promise<Uint8Array> {
  const res = await request(`/v1/videos/generations/${encodeURIComponent(job)}/preview.jpg`, { method: "GET" }, view);
  if (!res.ok) return failure(res);
  return new Uint8Array(await res.arrayBuffer());
}

/** The finished clip's mp4 bytes. */
export async function fetchClip(job: string, view?: FullView): Promise<Uint8Array> {
  const res = await request(`/v1/videos/generations/${encodeURIComponent(job)}/video.mp4`, { method: "GET", timeoutMs: 120_000 }, view);
  if (!res.ok) return failure(res);
  return new Uint8Array(await res.arrayBuffer());
}

/** The finished clip's JPEG poster (frame 0). */
export async function fetchPoster(job: string, view?: FullView): Promise<Uint8Array> {
  const res = await request(`/v1/videos/generations/${encodeURIComponent(job)}/poster.jpg`, { method: "GET", timeoutMs: 30_000 }, view);
  if (!res.ok) return failure(res);
  return new Uint8Array(await res.arrayBuffer());
}

/** Stops a queued or running clip, or deletes a finished one's files. Best effort: the caller never fails on it. */
export async function cancelOrDeleteVideo(job: string): Promise<void> {
  try {
    const res = await request(`/v1/videos/generations/${encodeURIComponent(job)}`, { method: "DELETE" });
    await res.arrayBuffer().catch(() => undefined);
  } catch { /* the Stack removes its own files after a day */ }
}

/** VIDEO-TIERS-01: `qualities.ltx25` is read defensively. `ready` counts only when it is exactly `true`, and a profile with an unusable size or length is dropped, so a half-written reply never offers a tier the Stack cannot run. */
export function withCheckedLtx25(status: StackVideoStatus): StackVideoStatus {
  if (!status.qualities) return status;
  const qualities = { ...status.qualities };
  const checked = (raw: unknown, names: ReadonlyArray<StackLtx25Profile["name"]>): StackLtx25Quality | undefined => {
    if (!raw || typeof raw !== "object") return undefined;
    const quality = raw as Partial<StackLtx25Quality> & { profiles?: unknown };
    const profiles = (Array.isArray(quality.profiles) ? quality.profiles : []).flatMap((p): StackLtx25Profile[] => {
      const x = p as Partial<StackLtx25Profile> | null;
      if (!x || !names.includes(x.name as StackLtx25Profile["name"]) || typeof x.width !== "number" || typeof x.height !== "number" || typeof x.max_seconds !== "number") return [];
      if (!(x.width > 0) || !(x.height > 0) || !(x.max_seconds > 0)) return [];
      return [{ ...x, name: x.name as StackLtx25Profile["name"], width: x.width, height: x.height, size: `${x.width}x${x.height}`, max_seconds: x.max_seconds } as StackLtx25Profile];
    });
    return { ...quality, ready: quality.ready === true, image_to_video: quality.image_to_video === true, end_image: quality.end_image === true, profiles };
  };
  const ltx25 = checked(qualities.ltx25, ["standard", "boost"]);
  const ltx25max = checked(qualities.ltx25max, ["max"]);
  if (ltx25) qualities.ltx25 = ltx25; else delete qualities.ltx25;
  if (ltx25max) qualities.ltx25max = ltx25max; else delete qualities.ltx25max;
  return { ...status, qualities };
}

export async function videoStatus(): Promise<StackVideoStatus | null> {
  try {
    const res = await request("/stack/v1/video", { method: "GET", timeoutMs: 5_000 });
    if (!res.ok) return null;
    const body = await res.json() as { video?: StackVideoStatus };
    return body.video ? withCheckedLtx25(body.video) : null;
  } catch {
    return null;
  }
}

export async function listVideoLoras(): Promise<StackVideoLora[]> {
  const res = await request("/stack/v1/video/loras", { method: "GET", timeoutMs: 8_000 });
  if (res.status === 404) return [];
  if (!res.ok) return failure(res);
  const body = await res.json() as { loras?: StackVideoLora[] } | StackVideoLora[];
  return Array.isArray(body) ? body : Array.isArray(body.loras) ? body.loras : [];
}

export async function addVideoLora(form: FormData): Promise<StackVideoLora> {
  const res = await request("/stack/v1/video/loras", { method: "POST", body: form, timeoutMs: 600_000 });
  if (!res.ok) return failure(res);
  return await res.json() as StackVideoLora;
}

export async function updateVideoLora(id: string, patch: { name?: string; classification?: "all-ages" | "adult-only"; strength_default?: number; trigger_words?: string[] }): Promise<StackVideoLora> {
  const res = await request(`/stack/v1/video/loras/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
  if (!res.ok) return failure(res);
  return await res.json() as StackVideoLora;
}

export async function removeVideoLora(id: string): Promise<void> {
  const res = await request(`/stack/v1/video/loras/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) return failure(res);
}

// VIDEO-LORA-07: the Stack's `video.lora.install` job (VIDEO-LORA-06). Home names the file; the Stack downloads it. The token rides in this one body only.
export interface StackLoraInstallBody {
  source: "huggingface" | "civitai"; url: string; name: string; licence: string; licence_acknowledged: boolean; audience: "all-ages" | "adult";
  trigger_words?: string[]; added_by?: string; base_model?: AnyBaseId; sha256_expected?: string; token?: string; source_url?: string;
}
export interface StackPictureLoraInstallBody {
  site: "huggingface" | "civitai"; url: string; name: string; licence?: string; licence_acknowledged?: boolean;
  classification?: "all-ages" | "adult-only"; trigger_words?: string[]; added_by?: string; base_model?: AnyBaseId;
  sha256_expected?: string; token?: string; source_url?: string;
}

/** The picture Stack names the source `site` and its adult class `adult-only`. */
export function pictureInstallBody(body: StackLoraInstallBody): StackPictureLoraInstallBody {
  return {
    site: body.source, url: body.url, name: body.name, licence: body.licence,
    licence_acknowledged: body.licence_acknowledged,
    classification: body.audience === "adult" ? "adult-only" : "all-ages",
    ...(body.trigger_words ? { trigger_words: body.trigger_words } : {}),
    ...(body.added_by ? { added_by: body.added_by } : {}),
    ...(body.base_model ? { base_model: body.base_model } : {}),
    ...(body.sha256_expected ? { sha256_expected: body.sha256_expected } : {}),
    ...(body.token ? { token: body.token } : {}),
    ...(body.source_url ? { source_url: body.source_url } : {}),
  };
}
export class StackInstallRefused extends StackVideoError {
  constructor(status: number, code: string, message: string, readonly existingId: string | null = null) { super(status, code, message); this.name = "StackInstallRefused"; }
}

async function refusal(res: Response): Promise<never> {
  let body: { error?: unknown; code?: unknown; existing_id?: unknown } = {};
  try { body = await res.json() as typeof body; } catch { /* no detail */ }
  throw new StackInstallRefused(res.status, typeof body.code === "string" ? body.code : `http_${res.status}`, typeof body.error === "string" && body.error ? body.error : "The style could not be downloaded right now. Try again in a few minutes.", typeof body.existing_id === "string" ? body.existing_id : null);
}

/** Starts the install job and returns its id at once. The Stack answers 409 duplicate_lora (with `existing_id`) when the hash is already in its library. */
export async function installStackLora(media: Media, body: StackLoraInstallBody): Promise<{ job: string }> {
  const path = media === "picture" ? "/stack/v1/image/loras/install" : "/stack/v1/video/loras/install";
  const payload = media === "picture" ? pictureInstallBody(body) : body;
  const res = await request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), timeoutMs: 30_000 });
  if (res.status !== 202 && res.status !== 200) return refusal(res);
  const parsed = await res.json() as { job?: string };
  if (!parsed.job) throw new StackVideoError(502, "bad_reply", "That did not work. Try again.");
  return { job: parsed.job };
}

export interface StackInstallJob { state: string; percent: number | null; completedBytes: number | null; totalBytes: number | null; status: string | null; reason: string | null; result: unknown }
export async function getStackInstallJob(job: string): Promise<StackInstallJob | null> {
  const res = await request(`/stack/v1/jobs/${encodeURIComponent(job)}`, { method: "GET", timeoutMs: 8_000 });
  if (res.status === 404) return null;
  if (!res.ok) return failure(res);
  // The Stack answers `{ job: {...} }` (measured against the live Stack 2026-11-04); read the inner job.
  const outer = await res.json() as Record<string, unknown>;
  const b = (outer.job && typeof outer.job === "object" ? outer.job : outer) as Record<string, unknown>;
  const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return { state: typeof b.state === "string" ? b.state : "running", percent: n(b.percent), completedBytes: n(b.completedBytes), totalBytes: n(b.totalBytes), status: typeof b.status === "string" ? b.status : null, reason: typeof b.reason === "string" ? b.reason : null, result: b.result ?? null };
}
