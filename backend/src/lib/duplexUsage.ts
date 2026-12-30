// FIX-01: proof, not belief, of who is still on the old duplex wire. Every /api/voice/duplex connection notes
// itself against the device row's own metadata (the `watermarks` JSON object, the same place sync cursors live),
// so no new table is needed. The note keeps the last connection time and a count per day inside a
// rolling 14 day window; the report turns those into counts per device for the diagnostics summary.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";

/** Connections older than this fall out of the count. */
const WINDOW_MS = 14 * 24 * 60 * 60_000;

export interface DuplexUsageRow {
  deviceId: string;
  kind: string;
  /** ISO time of the most recent duplex connection, null when the device never connected. */
  lastSeenAt: string | null;
  /** Connections inside the last 14 days. */
  count: number;
}

interface DuplexWatermark {
  lastSeenAt: string;
  /** Connections per UTC day (YYYY-MM-DD) inside the window: a bounded size however often a robot reconnects. */
  days: Record<string, number>;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function readWatermark(row: { watermarks: string }): DuplexWatermark | null {
  const parsed = (JSON.parse(row.watermarks) as Record<string, unknown>)["duplex"];
  if (parsed === null || typeof parsed !== "object") return null;
  const mark = parsed as Partial<DuplexWatermark>;
  if (typeof mark.lastSeenAt !== "string" || mark.days === null || typeof mark.days !== "object") return null;
  const days: Record<string, number> = {};
  for (const [day, n] of Object.entries(mark.days)) if (typeof n === "number") days[day] = n;
  return { lastSeenAt: mark.lastSeenAt, days };
}

/** Sum of the connections on days that fall inside the 14 day window ending at nowMs. */
function countIn(days: Record<string, number>, nowMs: number): number {
  const first = dayOf(nowMs - WINDOW_MS);
  return Object.entries(days).reduce((sum, [day, n]) => (day > first ? sum + n : sum), 0);
}

/** One duplex socket opened for this device. Keeps the last connection time and prunes the count to 14 days. */
export function noteDuplexConnection(deviceId: string, nowMs: number = Date.now()): void {
  const row = db.select().from(devices).where(eq(devices.id, deviceId)).get();
  if (!row) return; // An unpaired id carries no row to hang the note on; nothing to keep.
  const watermarks = JSON.parse(row.watermarks) as Record<string, unknown>;
  const previous = readWatermark(row);
  const first = dayOf(nowMs - WINDOW_MS);
  const days: Record<string, number> = {};
  for (const [day, n] of Object.entries(previous?.days ?? {})) if (day > first) days[day] = n;
  days[dayOf(nowMs)] = (days[dayOf(nowMs)] ?? 0) + 1;
  watermarks["duplex"] = { lastSeenAt: new Date(nowMs).toISOString(), days } satisfies DuplexWatermark;
  db.update(devices).set({ watermarks: JSON.stringify(watermarks) }).where(eq(devices.id, deviceId)).run();
}

/** Every paired device with its duplex history: id, kind, last seen and the 14 day count. A device silent for
 * 15 days still appears, with a count of 0. Devices that never spoke the wire are absent. */
export function duplexUsageReport(nowMs: number = Date.now()): DuplexUsageRow[] {
  return db.select({ id: devices.id, kind: devices.kind, watermarks: devices.watermarks }).from(devices).all()
    .map((row) => {
      const mark = readWatermark(row);
      return {
        deviceId: row.id,
        kind: row.kind,
        lastSeenAt: mark?.lastSeenAt ?? null,
        count: mark ? countIn(mark.days, nowMs) : 0,
      };
    })
    .filter((entry) => entry.lastSeenAt !== null);
}

const openSockets = new Map<string, Set<() => void>>();

/** (plan F19) Keeps a way to end a device's duplex socket when the device is deleted. Returns the unregister. */
export function registerDuplexSocket(deviceId: string, close: () => void): () => void {
  const set = openSockets.get(deviceId) ?? new Set<() => void>();
  set.add(close);
  openSockets.set(deviceId, set);
  return () => {
    set.delete(close);
    if (set.size === 0 && openSockets.get(deviceId) === set) openSockets.delete(deviceId);
  };
}

export function closeDuplexSockets(deviceId: string): void {
  for (const close of [...(openSockets.get(deviceId) ?? [])]) {
    try { close(); } catch { /* already gone */ }
  }
  openSockets.delete(deviceId);
}
