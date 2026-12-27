// VIDEO-GEN-05: whether the Stack has a video engine that can make a clip right now. The video tool is offered only
// then, so the model never sees a tool that would fail for want of a model (rule 6 still covers a failure after the
// offer). A read failure is "not ready"; the answer is cached briefly so a chat turn pays for it at most once every
// 20 seconds.
import { plainEngineLine } from "@/lib/pictures/plainLine";
import { isStackConfigured } from "@/lib/stackEngine";
import { roleHealth } from "@/lib/roleHealth";
import { videoStatus, type StackVideoStatus } from "./stack";
import { h3VideoReady, ltx25MaxReady, ltx25VideoReady, quickVideoReady } from "./quality";

// The two video part ids Home still names until HOME-PARTS-03 draws the cards from the Stack's parts list and VIDEO-WAN-REMOVE-01 deletes Wan.
export const WAN_VIDEO_PART_ID = "fastwan2-2-ti2v-5b-mlx-bf16";
export const LTX_VIDEO_PART_ID = "ltx-2-5-q8-distilled-mlx";
export const ADULT_VIDEO_LICENCE_LINE = "Videos with sound need the newer video model. An admin can accept its licence and install it in Settings, AI and media, AI and models.";
export const ADULT_VIDEO_INSTALL_LINE = "Videos with sound need the newer video model. An admin can install it in Settings, AI and media, AI and models.";

let cached: { at: number; status: StackVideoStatus | null } | null = null;
let forTests: StackVideoStatus | null | undefined;
const TTL_MS = 20_000;

/** Test seam: the Stack's video status (null: no engine), or undefined to read for real. */
export function __setVideoStatusForTests(status: StackVideoStatus | null | undefined): void { forTests = status; cached = null; }
export function __setVideoStatusReaderForTests(reader: (() => Promise<StackVideoStatus | null>) | null): void { statusReaderForTests = reader; cached = null; }
let statusReaderForTests: (() => Promise<StackVideoStatus | null>) | null = null;

export async function videoEngineStatus(): Promise<StackVideoStatus | null> {
  if (statusReaderForTests) return statusReaderForTests();
  if (forTests !== undefined) return forTests;
  if (!isStackConfigured()) return null;
  if (cached && Date.now() - cached.at < TTL_MS) return cached.status;
  const status = await videoStatus();
  cached = { at: Date.now(), status };
  return status;
}

/** The last status read, without waiting (a page fill is synchronous): the test status, else the cached read; a stale or empty cache starts a refresh for the next page. */
export function peekVideoEngineStatus(): StackVideoStatus | null {
  if (forTests !== undefined) return forTests;
  if (!isStackConfigured()) return null;
  if (!cached || Date.now() - cached.at >= TTL_MS) void videoEngineStatus().catch(() => undefined);
  return cached?.status ?? null;
}

export function dropVideoStatusCache(): void { cached = null; }

/** The engine is installed and able to take a job (setting up, idle or running all count: the job queues). Either kind counts: a computer with only Detailed installed can still make a video. */
/** `adult` (default false) says LTX-2.5 may count: it serves adults only, so a teen or a child is ready only when Wan Quick is (VIDEO-TIERS-01, rules 0, 8, 10). */
export function videoStatusReady(status: StackVideoStatus | null, adult = false): boolean {
  if (!status) return false;
  if (status.available === false) return false;
  return adult ? h3VideoReady(status) || ltx25VideoReady(status) || ltx25MaxReady(status) : quickVideoReady(status);
}

export async function videoEngineReady(adult = false): Promise<boolean> {
  return videoStatusReady(await videoEngineStatus(), adult);
}

/** The Stack itself cannot be contacted (separate from a reachable Stack with no video engine). */
export async function videoStackReachable(): Promise<boolean> {
  if (!isStackConfigured()) return false;
  try { return (await roleHealth("video", { live: true, fresh: true })).reason !== "stack_unreachable"; }
  catch { return false; }
}


/** A ready status for tests. `ltx25: "ready"` or `"missing"` adds LTX-2.5 status. */
export function readyVideoStatusForTests(overrides: Partial<StackVideoStatus> & { quickMissing?: boolean; /** VIDEO-INPUTS-01: the Stack reports `image_to_video` true (and `end_image`) on LTX-2.5 Standard and Boost / on Max. */ ltx25Picture?: boolean; ltx25maxPicture?: boolean; /** LTX-2.5 as the Stack reports it (VIDEO-TIERS-01): `"ready"` serves it, `"missing"` reports it not ready; left out is a Stack without it. */ ltx25?: "ready" | "missing"; /** LTX25-MAX-01: the Max profile as the Stack reports it: `"ready"` serves it, `"not-installed"` has the engine without the 71 GB pack, `"missing"` has neither. Left out is a Stack without it. */ ltx25max?: "ready" | "not-installed" | "missing"; /** The seconds the Stack's Max profile allows (default 10). */ ltx25maxSeconds?: number } = {}): StackVideoStatus {
  const { quickMissing, ltx25, ltx25max, ltx25maxSeconds, ltx25Picture, ltx25maxPicture, ...rest } = overrides;
  const base: StackVideoStatus = {
    state: "idle", phase: null, available: true, code: null, reason: null, tier: "p128",
    memory: { fits: true, reason: null, peak_gb: 44.1 }, model: { id: "wan2.2-ti2v-5b-fastwan-mlx", installed: true },
    limits: { max_seconds: 5, fps: 24, default_size: "832x480", max_pixels: 399360, size_step: 32, min_side: 256, max_frames: 121, max_loras: 4, max_lora_strength: 2, max_prompt_chars: 4000, queue_max: 4 },
    loras_supported: true, lora_count: 0, audio: false,
    reference_images: { generated: true, uploaded: false, reason: "" },
    ...rest,
  };
  if (!quickMissing && !ltx25 && !ltx25max) return base;
  const ltx25Quality = ltx25 ? { ready: ltx25 === "ready", installed: ltx25 === "ready", available: true, environment: { ok: ltx25 === "ready" }, limits: { max_seconds: 10, fps: 24 }, ...(ltx25Picture ? { image_to_video: true, end_image: true } : {}), profiles: [
    { name: "standard" as const, size: "512x256", width: 512, height: 256, max_seconds: 10, max_frames: 241, peak_gb: 39.4, short_peak_gb: 25.3 },
    { name: "boost" as const, size: "640x320", width: 640, height: 320, max_seconds: 5, max_frames: 121, peak_gb: 32.4, short_peak_gb: 32.4 },
    { name: "boost" as const, size: "768x448", width: 768, height: 448, max_seconds: 5, max_frames: 121, peak_gb: 45.8, short_peak_gb: 45.8 },
  ] } : undefined;
  const maxSeconds = ltx25maxSeconds ?? 10;
  const ltx25MaxQuality = ltx25max ? { ready: ltx25max === "ready", installed: ltx25max === "ready", available: true, environment: { engine: "ltx25-max-gen", ready: ltx25max !== "missing" }, ...(ltx25maxPicture ? { image_to_video: true, end_image: true } : {}), limits: { max_seconds: maxSeconds, fps: 24, default_size: "1024x576", size_step: 64, max_frames: maxSeconds * 24 + 1 }, install: { download_bytes: 70_994_013_114, remaining_bytes: ltx25max === "ready" ? 0 : 70_994_013_114 }, licence: { id: "ltx-2.x-community-2026-08-11", name: "LTX-2.x Community License Agreement (2026-08-11)", url: "https://example.com/licence" }, profiles: [
    { name: "max" as const, size: "1024x576", width: 1024, height: 576, max_seconds: maxSeconds, max_frames: maxSeconds * 24 + 1, peak_gb: 48.6, admit_gb: 51 },
  ] } : undefined;
  const quick = { id: "fastwan2-2-ti2v-5b-mlx-bf16", installed: !quickMissing, available: true, audio: false, limits: { max_seconds: 5, fps: 24, default_size: "832x480" }, memory: { fits: true, reason: null, peak_gb: 44 }, install: { models: [], remaining_bytes: 0, download_bytes: 0 }, licence: null, lora_base_model: "wan2.2-ti2v-5b" } satisfies NonNullable<StackVideoStatus["qualities"]>["quick"];
  return { ...base, state: quickMissing ? "not-installed" : base.state, qualities: { quick, detailed: { id: "ltx25-q8", installed: ltx25Quality?.ready === true, available: true, audio: true, limits: { max_seconds: 5, fps: 24, default_size: "768x448" }, memory: { fits: true, reason: null, peak_gb: 44 }, install: { models: [], remaining_bytes: 0, download_bytes: 0 }, licence: null, lora_base_model: "ltx-2.5" }, ...(ltx25Quality ? { ltx25: ltx25Quality } : {}), ...(ltx25MaxQuality ? { ltx25max: ltx25MaxQuality } : {}) } };
}

/** LTX25-MAX-01: why Max cannot be made now, as one plain line (the Create level's disabled reason and Make it Max's refusal read it). The Stack's pack is installed from Settings, AI and media, AI and models, which carries the size and the licence prompt. */
export function videoMaxNotReadyReason(engine: StackVideoStatus | null): string {
  const max = engine?.qualities?.ltx25max;
  if (max && max.installed === false) return "Max is not installed on this computer yet. An admin can get it in Settings, AI and media, AI and models.";
  return "Max is not ready on this computer yet. An admin can check Settings, AI and media, AI and models.";
}

/** VF-WORDS-01: the video model here works from words but cannot start from a picture. */
export const NO_PICTURE_START_LINE = "The video model on this computer can't start from a picture yet. Describe the video in words and I'll make it from that.";
const NO_VIDEO_MODEL = "No video model is installed on this computer yet. An admin can add one in Settings, AI and media, AI and models.";
const VIDEO_ENGINE_UNREACHABLE = "Videos are not ready yet. Try again in a few minutes.";

/** Why a video cannot be made now, in the person's terms (see pictureNotReadyReason). */
export function videoNotReadyReason(engine: StackVideoStatus | null, adult = false): string {
  if (adult && !h3VideoReady(engine) && !ltx25VideoReady(engine) && !ltx25MaxReady(engine)) return engine?.qualities?.ltx25?.licence && engine.qualities.ltx25.licence.accepted_at === null ? ADULT_VIDEO_LICENCE_LINE : ADULT_VIDEO_INSTALL_LINE;
  return (engine?.reason ? plainEngineLine(engine.reason) : null) ?? (engine === null ? VIDEO_ENGINE_UNREACHABLE : NO_VIDEO_MODEL);
}
