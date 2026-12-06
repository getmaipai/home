// MUSIC-GEN-03: whether the Stack has a music engine that can make a song right now. The music tool is offered only
// then, so the model never sees a tool that would fail for want of a model (rule 6 still covers a failure after the
// offer). A read failure is "not ready"; the answer is cached briefly so a chat turn pays for it at most once every
// 20 seconds.
import { isStackConfigured } from "@/lib/stackEngine";
import { slotIsOff, type Tier } from "@/lib/tiers";
import { musicStatus, musicStackConfigured, soundStatus, type StackMusicStatus, type StackSoundStatus } from "./stack";
import type { MusicRequest } from "./types";

let cached: { at: number; status: StackMusicStatus | null } | null = null;
// The last status that named a ready engine. A read that fails (the Stack is busy loading a model, a 5 s timeout) must not
// take the song tool away from the next chat turns: the live hub once answered a song request with lyrics only.
let lastReady: { at: number; status: StackMusicStatus } | null = null;
const KEEP_READY_MS = 5 * 60_000;
/** The status to use now: a failed read (null) keeps the last ready one for up to five minutes. */
export function settleMusicStatus(read: StackMusicStatus | null, previous: { at: number; status: StackMusicStatus } | null, now: number): StackMusicStatus | null {
  return read === null && previous && now - previous.at < KEEP_READY_MS ? previous.status : read;
}
let forTests: StackMusicStatus | null | undefined;
const TTL_MS = 20_000;
let clockForTests: (() => number) | null = null;
let probeForTests: (() => Promise<StackMusicStatus | null>) | null = null;
const clock = (): number => (clockForTests ?? Date.now)();
const probe = (): Promise<StackMusicStatus | null> => (probeForTests ?? musicStatus)();
/** Test seams: the clock the cache reads, and the Stack read itself (null restores each). */
export function __setMusicClockForTests(fn: (() => number) | null): void { clockForTests = fn; }
export function __setMusicProbeForTests(fn: (() => Promise<StackMusicStatus | null>) | null): void { probeForTests = fn; }

/** Test seam: the Stack's music status (null: no engine), or undefined to read for real. */
export function __setMusicStatusForTests(status: StackMusicStatus | null | undefined): void { forTests = status; cached = null; lastRead = null; }

// The last real read, as the Stack answered it (a failed read is null here, never papered over by `lastReady`). A minor's song reads this and nothing older.
let lastRead: { at: number; status: StackMusicStatus | null } | null = null;
/** A teen's or child's song needs the Stack to really have the sung-word check; a status older than this is read again, never served. */
export const MINOR_STATUS_MAX_AGE_MS = 30_000;
/** Whether a remembered read can still be used for a minor: only inside the limit (a failed read counts: it stays "not ready"). */
export function minorStatusIfFresh(memory: { at: number; status: StackMusicStatus | null } | null, now: number): { fresh: true; status: StackMusicStatus | null } | { fresh: false } {
  return memory && now >= memory.at && now - memory.at <= MINOR_STATUS_MAX_AGE_MS ? { fresh: true, status: memory.status } : { fresh: false };
}

// One Stack read at a time: the turn's offer, the song tool and the job chokepoint ask within the same moment, and they share the answer.
let inflight: Promise<{ read: StackMusicStatus | null; settled: StackMusicStatus | null }> | null = null;
function readNow(): Promise<{ read: StackMusicStatus | null; settled: StackMusicStatus | null }> {
  inflight ??= (async () => {
    const read = await probe();
    const settled = settleMusicStatus(read, lastReady, clock());
    lastRead = { at: clock(), status: read };
    if (read && musicStatusReady(read)) lastReady = { at: clock(), status: read };
    else if (read) lastReady = null;
    cached = { at: clock(), status: settled };
    return { read, settled };
  })().finally(() => { inflight = null; });
  return inflight;
}

export async function musicEngineStatus(): Promise<StackMusicStatus | null> {
  if (forTests !== undefined) return forTests;
  if (!isStackConfigured() && !probeForTests) return null;
  if (cached && clock() - cached.at < TTL_MS) return cached.status;
  return (await readNow()).settled;
}

/**
 * The same status for a teen's or child's song, failing closed: the last real read when it is at most 30 seconds old, otherwise a new read; a failed read is
 * null (not ready), never the five-minute grace the adult path keeps. After a Stack rollback a cached "ready" must not claim the check is still there.
 */
export async function musicEngineStatusForMinor(): Promise<StackMusicStatus | null> {
  if (forTests !== undefined) return forTests;
  if (!isStackConfigured() && !probeForTests) return null;
  const known = minorStatusIfFresh(lastRead, clock());
  if (known.fresh) return known.status;
  return (await readNow()).read;
}
export async function musicEngineReadyForMinor(): Promise<boolean> { return musicStatusReady(await musicEngineStatusForMinor()); }

export function dropMusicStatusCache(): void { cached = null; lastReady = null; lastRead = null; inflight = null; soundCached = null; }

/** The engine is installed and able to take a job (setting up, idle or running all count: the job queues). */
export function musicStatusReady(status: StackMusicStatus | null): boolean {
  if (!status || !status.limits || !Number.isFinite(status.limits.max_seconds) || !Number.isFinite(status.limits.min_seconds)) return false;
  if (status.state === "unsupported" || status.state === "off" || status.state === "not-installed") return false;
  return status.available === true;
}

export async function musicEngineReady(): Promise<boolean> {
  return musicStatusReady(await musicEngineStatus());
}

/**
 * MUSIC-MAX-01: whether a Max choice is offered at all. The Stack lists `max` in `quality` and an admin has not switched the Max music level off.
 * The slot's model `recommended` counts: the engine has one maker per level, so Max's recommended model is the Stack's XL SFT maker (`maxAvailable`
 * in lib/tiers.ts is for categories whose Max needs a model of its own).
 */
export function musicMaxOffered(status: StackMusicStatus | null): boolean {
  return !!status && Array.isArray(status.quality) && status.quality.includes("max") && !slotIsOff("music", "max");
}
/** Whether the Max models are installed. The Stack runs a Max song as Boost when they are not, so Home never assumes it from the offer alone. */
export function musicMaxInstalled(status: StackMusicStatus | null): boolean { return status?.max_model?.installed === true; }
export const MUSIC_MAX_NOT_INSTALLED_LINE = "The Max music model is not installed on this computer yet, so this one is made at Boost.";
/** The maker a granted level really runs at on this engine: Max only when offered and installed, else Boost (Detailed) when the engine has it, else Quick. */
export function musicQualityFor(status: StackMusicStatus | null, tier: Tier): NonNullable<MusicRequest["quality"]> {
  if (tier === "standard") return "quick";
  if (tier === "max" && musicMaxOffered(status) && musicMaxInstalled(status)) return "max";
  return status?.quality.includes("detailed") ? "detailed" : "quick";
}
/** The level a maker belongs to, for the household queue and the card (Quick is Standard, Detailed is Boost). */
export const musicTierOf = (quality: MusicRequest["quality"]): "standard" | "boost" | "max" => quality === "max" ? "max" : quality === "detailed" ? "boost" : "standard";

/** A ready status for tests. */
export function readyMusicStatusForTests(overrides: Partial<StackMusicStatus> = {}): StackMusicStatus {
  return { state: "idle", available: true, limits: { min_seconds: 10, max_seconds: 600 }, quality: ["quick", "detailed"], ...overrides };
}

// MP-07: the Stack's sound-effects role. Read the same way as the music status (cached 20 s; a failed read is "not ready").
let soundCached: { at: number; status: StackSoundStatus | null } | null = null;
let soundForTests: StackSoundStatus | null | undefined;
/** Test seam: the Stack's sound status (null: no sound engine), or undefined to read for real. */
export function __setSoundStatusForTests(status: StackSoundStatus | null | undefined): void { soundForTests = status; soundCached = null; }
export async function soundEngineStatus(): Promise<StackSoundStatus | null> {
  if (soundForTests !== undefined) return soundForTests;
  if (!musicStackConfigured()) return null;
  if (soundCached && Date.now() - soundCached.at < TTL_MS) return soundCached.status;
  const status = await soundStatus();
  soundCached = { at: Date.now(), status };
  return status;
}
/** The sound model is installed and the computer can run it. The worker builds or starts on the first sound, so needs-setup and building count (the job queues). */
export function soundStatusReady(status: StackSoundStatus | null): boolean {
  if (!status || !status.limits || !Number.isFinite(status.limits.max_seconds) || !Number.isFinite(status.limits.min_seconds) || status.limits.max_seconds <= 0) return false;
  if (!["idle", "needs-setup", "building", "running"].includes(status.state)) return false;
  return status.available === true && status.model?.installed === true;
}
/** A ready sound status for tests. */
export function readySoundStatusForTests(overrides: Partial<StackSoundStatus> = {}): StackSoundStatus {
  return { state: "idle", available: true, code: null, reason: null, tier: "standard",
    model: { id: "stable-audio-3-small-sfx", installed: true, licence: "Stability AI Community License; Gemma Terms of Use (T5Gemma text encoder)", licence_accepted_at: "2026-11-13T00:00:00Z" },
    limits: { min_seconds: 1, max_seconds: 47, default_seconds: 5, min_steps: 4, max_steps: 16, default_steps: 8, max_prompt_chars: 1000, queue_max: 4, target_lufs: -16, loop: false }, ...overrides };
}
