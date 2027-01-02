import type { AimResult } from "@/lib/findThing";

type Pending = { aimId: string; resolve(result: AimResult): void; timer: ReturnType<typeof setTimeout> };
const pending = new Map<string, Pending>();
const bearingOffsets = new Map<string, number>();

export function robotBearingOffset(deviceId: string): number { return bearingOffsets.get(deviceId) ?? 0; }
export function setRobotBearingOffset(deviceId: string, offsetDeg: number): void { if (Number.isFinite(offsetDeg)) bearingOffsets.set(deviceId, offsetDeg); }

export function waitForFindPicture(deviceId: string, aimId: string, timeoutMs: number): Promise<AimResult> {
  const older = pending.get(deviceId);
  if (older) {
    clearTimeout(older.timer);
    pending.delete(deviceId);
    older.resolve({ none: true });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pending.get(deviceId)?.aimId === aimId) pending.delete(deviceId);
      resolve({ none: true });
    }, timeoutMs);
    pending.set(deviceId, { aimId, resolve, timer });
  });
}

export function deliver(deviceId: string, aimId: string, result: AimResult): void {
  const current = pending.get(deviceId);
  if (!current || current.aimId !== aimId) return;
  clearTimeout(current.timer);
  pending.delete(deviceId);
  current.resolve(result);
}

/** The `aim` command of a bot, as it goes over its voice socket. Bot-neutral: any body that can turn a camera answers it with one picture. */
export type AimCommand = { type: "command"; name: "aim"; command_id: "aim"; aim_id: string; yaw_deg?: number; max_deg_per_s: number; hold_s: number };
const aimers = new Map<string, (message: AimCommand) => void>();
const AIM_WAIT_MS = 12_000;
const GLANCE_HOLD_S = 3;

/** The voice connection of a bot registers how to send it a command; the returned function forgets it. */
export function registerRobotAimer(deviceId: string, send: (message: AimCommand) => void): () => void {
  aimers.set(deviceId, send);
  return () => { if (aimers.get(deviceId) === send) aimers.delete(deviceId); };
}

/** Turns the bot's head to a yaw (degrees, left positive) for one picture, then lets go of the head. Null when the bot is not connected or no picture came. */
export async function aimedPicture(deviceId: string, yawDeg: number, now = Date.now()): Promise<Extract<AimResult, { jpeg: Uint8Array }> | null> {
  const send = aimers.get(deviceId);
  if (!send || !Number.isFinite(yawDeg)) return null;
  const aimId = `aim-look-${now.toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
  const waiting = waitForFindPicture(deviceId, aimId, AIM_WAIT_MS);
  send({ type: "command", name: "aim", command_id: "aim", aim_id: aimId, yaw_deg: yawDeg, max_deg_per_s: 30, hold_s: 8 });
  const result = await waiting;
  // The look is over either way: let go of the head, as a finished search does.
  send({ type: "command", name: "aim", command_id: "aim", aim_id: `${aimId}-done`, max_deg_per_s: 30, hold_s: 0 });
  return "jpeg" in result ? result : null;
}

/** A short look at a bearing with no picture waited for: the bot holds for a few seconds and lets go by itself. A picture it sends back
 * for this id is not awaited, so it is dropped. False when the bot is not connected. */
export function glanceAim(deviceId: string, yawDeg: number, now = Date.now()): boolean {
  const send = aimers.get(deviceId);
  if (!send || !Number.isFinite(yawDeg)) return false;
  send({ type: "command", name: "aim", command_id: "aim", aim_id: `aim-glance-${now.toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`, yaw_deg: yawDeg, max_deg_per_s: 60, hold_s: GLANCE_HOLD_S });
  return true;
}

/** True while this bot is connected and can be asked for an aimed picture. */
export function canAim(deviceId: string): boolean { return aimers.has(deviceId); }

export function __resetAimersForTests(): void { aimers.clear(); }
