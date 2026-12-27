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
