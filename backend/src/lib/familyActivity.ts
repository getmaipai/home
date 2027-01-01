// HOST-LAUNCH-02 (wired 2026-11-12): the hub tells the development lease broker (scripts/jobs/lease.ts) when a family chat turn is in
// flight, so that in gated mode dev leases wait for it and yield to it. A file, not a call: the hub may be a root service and the broker
// runs as the user, so a small world-readable file in the hub's data directory is the one thing both can reach (local-app/family-active.json,
// path override MAIPAI_FAMILY_ACTIVITY). It says how many turns are running and until when that is true (a refresh every 20 s keeps it
// fresh; a hub that dies mid-turn lets the claim lapse after 60 s). It never queues, caps or delays a turn: every write is advisory and a
// failed write is ignored. The turn itself is unchanged.
import { renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { classDir } from "@/lib/paths";
import { makeDir } from "@/lib/classFolders";

export const familyActivityPath = (): string => process.env.MAIPAI_FAMILY_ACTIVITY ?? join(classDir("runtime"), "family-active.json");
const CLAIM_SECONDS = 60;
const REFRESH_MS = 20_000;

let active = 0;
let lastActiveAt = 0; // epoch seconds of the most recent family chat turn start; the dev lease broker reads it to yield to a person who just used the hub
let timer: ReturnType<typeof setInterval> | null = null;

function write(): void {
  try {
    const f = familyActivityPath();
    makeDir(dirname(f), { recursive: true });
    const tmp = `${f}.tmp.${process.pid}`;
    writeFileSync(tmp, JSON.stringify({ active, until: Math.floor(Date.now() / 1000) + CLAIM_SECONDS, last_active_at: lastActiveAt }), { mode: 0o644 });
    renameSync(tmp, f);
  } catch { /* advisory: a dev tool reading this must never be able to stop a chat turn */ }
}

/** Counts one family chat turn until the lease's own release (once). Returns the same lease. */
export function trackFamilyTurn<T extends { release(): void }>(lease: T): T {
  active += 1;
  lastActiveAt = Math.floor(Date.now() / 1000);
  write();
  if (!timer) { timer = setInterval(write, REFRESH_MS); timer.unref?.(); }
  const release = lease.release.bind(lease);
  let counted = true;
  lease.release = () => {
    if (counted) {
      counted = false; active = Math.max(0, active - 1); write();
      if (active === 0 && timer) { clearInterval(timer); timer = null; }
    }
    release();
  };
  return lease;
}

/** How long a heard voice counts as a person using the hub. A robot or phone voice starts a turn only after the words are read, a second or more later; the claim starts at the first speech so development work already holds back (2026-12-22: robot turns were silent for up to 74 s while test suites ran on the same machine). */
export const VOICE_HOLD_MS = 30_000;
let voiceTimer: ReturnType<typeof setTimeout> | null = null;

/** A person is speaking to a bot: counts as one family turn for VOICE_HOLD_MS after the latest speech. Advisory, like the rest of this file. */
export function noteVoiceActivity(holdMs: number = VOICE_HOLD_MS): void {
  if (voiceTimer) clearTimeout(voiceTimer);
  else active += 1;
  lastActiveAt = Math.floor(Date.now() / 1000);
  write();
  if (!timer) { timer = setInterval(write, REFRESH_MS); timer.unref?.(); }
  voiceTimer = setTimeout(() => {
    voiceTimer = null;
    active = Math.max(0, active - 1);
    write();
    if (active === 0 && timer) { clearInterval(timer); timer = null; }
    tellIfVoiceIdle();
  }, holdMs);
  voiceTimer.unref?.();
}

let spokenTurns = 0;
const idleListeners = new Set<() => void>();
const tellIfVoiceIdle = (): void => { if (!voiceLive()) for (const listener of idleListeners) listener(); };

/** RV2: someone spoke within the voice hold, or a spoken turn is still being answered. Coding requests wait while this is true (lib/codeGate.ts). */
export const voiceLive = (): boolean => voiceTimer !== null || spokenTurns > 0;

/** RV2: runs `listener` each time the last live voice turn ends. */
export function onVoiceIdle(listener: () => void): void { idleListeners.add(listener); }

/** RV2: marks one spoken turn as live until its lease is released (once), then for `holdAfterMs` more, while the reply is still being heard. Returns the same lease. */
export function trackVoiceTurn<T extends { release(): void }>(lease: T, holdAfterMs: number = VOICE_HOLD_MS): T {
  spokenTurns += 1;
  const release = lease.release.bind(lease);
  let counted = true;
  lease.release = () => {
    if (counted) { counted = false; spokenTurns = Math.max(0, spokenTurns - 1); noteVoiceActivity(holdAfterMs); }
    release();
  };
  return lease;
}

/** For the health facts (lib/shipHealth.ts): the claim file sits in a folder only the service account reads. */
export const familyActiveCount = (): number => active;

export function __resetFamilyActivityForTests(): void { active = 0; lastActiveAt = 0; spokenTurns = 0; if (voiceTimer) { clearTimeout(voiceTimer); voiceTimer = null; } if (timer) { clearInterval(timer); timer = null; } }
