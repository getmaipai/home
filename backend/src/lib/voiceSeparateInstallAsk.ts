// The separation part is installed on first need (docs/design/voice-separation-2027-01-01.md, "Installing it"): the first busy room for a
// bot that may separate asks the Stack for it, once a day at most for this hub. Quiet-room checks never ask, and run only once it is
// installed. Never on the turn path: nothing waits and nothing throws.
import { BUSY_ROOM } from "./busyRoomThresholds";
import { StackError } from "./stack/errors";
import { listStackComponents } from "./stackComponents";
import { getStackClient } from "./stackEngine";

const PART_ID = "mossformer2-ss-16k";
let askedAt: number | null = null;
let known: { installed: boolean; at: number } | null = null;

/** Whether the Stack lists the part as installed. The answer is kept a few minutes; no answer is no. */
export async function separationInstalled(nowMs: number = Date.now()): Promise<boolean> {
  if (known && nowMs - known.at < BUSY_ROOM.PART_CHECK_MS) return known.installed;
  let installed = false;
  try { installed = (await listStackComponents()).components.some((part) => part.id === PART_ID && part.state === "installed"); } catch { /* no Stack to ask */ }
  known = { installed, at: nowMs };
  return installed;
}

/** A separation call said the part is not there, whatever the list said earlier. */
export function noteSeparationMissing(nowMs: number = Date.now()): void { known = { installed: false, at: nowMs }; }

/** Whether a failed separation call said the part is not installed. */
export function saysNotInstalled(error: unknown): boolean {
  if (!(error instanceof StackError) || !error.body) return false;
  try { return (JSON.parse(error.body) as { code?: unknown }).code === "not_installed"; } catch { return false; }
}

export function askToInstallSeparation(nowMs: number = Date.now()): void {
  if (askedAt !== null && nowMs - askedAt < BUSY_ROOM.INSTALL_ASK_MS) return;
  void (async () => {
    if (await separationInstalled()) return;
    // Checked again: two busy lines can both get this far.
    if (askedAt !== null && nowMs - askedAt < BUSY_ROOM.INSTALL_ASK_MS) return;
    askedAt = nowMs;
    await getStackClient().installPart?.(PART_ID);
  })().catch(() => undefined);
}

export function __resetInstallAskForTests(): void { askedAt = null; known = null; }
