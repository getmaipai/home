import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { makeDir } from "@/lib/classFolders";
let until = 0;
export function armFindCapture(minutes: number, now = Date.now()): number { until = now + Math.max(1, Math.min(30, Math.floor(minutes))) * 60_000; return until; }
export function disarmFindCapture(): void { until = 0; }
export function findCaptureArmed(now = Date.now()): boolean { if (until <= now) { until = 0; return false; } return true; }
export function captureFindFrame(input: { jpeg: Uint8Array; pose: { yaw_deg: number; pitch_deg: number; body_yaw_deg: number; settled: boolean }; person: boolean; now?: number }): boolean {
  const now = input.now ?? Date.now();
  if (until <= now) { until = 0; return false; }
  if (input.person) return false;
  const date = new Date(now).toISOString().slice(0, 10);
  const dir = join(dataDir, "find-captures", date); makeDir(dir, { recursive: true });
  const id = `${now}-${Math.random().toString(36).slice(2, 8)}`;
  writeFileSync(join(dir, `${id}.jpg`), input.jpeg, { mode: 0o600 });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify(input.pose), { mode: 0o600 });
  return true;
}
