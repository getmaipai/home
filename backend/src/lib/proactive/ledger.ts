// PROACT-03: the stored ledger of what each robot said first. Said means said: a row is written only from the robot's
// answer, never when a command is queued. It survives restarts, feeds the last-8 opener list and the "What it told
// you today" page, and is deleted after 7 days. "Someone was in view" is a yes or no; who is never stored (rule R1).
import { and, desc, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { db } from "@/db";
import { proactiveItems } from "@/db/schema";
import { OPENER_MEMORY, type Intent } from "@/lib/proactive/phrasing";
import type { LedgerEntry, Telling } from "@/lib/proactive/followups";

export type LedgerRow = typeof proactiveItems.$inferSelect;
const KEEP_MS = 7 * 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export type TellingKind = Telling | "missed";
export interface SaidInput { deviceId: string; source: string; fingerprint: string; stateKey: string; tier: number; telling: TellingKind; intent: Intent; opener: string; precursor?: string; label: string; heard: boolean; now?: number }

export function recordSaid(input: SaidInput): LedgerRow {
  const now = input.now ?? Date.now();
  const row = { id: `pi-${crypto.randomUUID()}`, deviceId: input.deviceId, source: input.source, fingerprint: input.fingerprint, stateKey: input.stateKey, tier: input.tier, telling: input.telling, intent: input.intent, opener: input.opener, precursor: input.precursor ?? "none", label: input.label.slice(0, 80), heard: input.heard, saidAt: new Date(now).toISOString(), acknowledgedAt: null, dismissedAt: null };
  db.insert(proactiveItems).values(row).run();
  prune(now);
  return row;
}

function prune(now: number): void { db.delete(proactiveItems).where(lt(proactiveItems.saidAt, new Date(now - KEEP_MS).toISOString())).run(); }

/** One entry per (device, fingerprint) built from its rows. Null when it was never said there. */
export function ledgerFor(deviceId: string, fingerprint: string, now: number = Date.now()): LedgerEntry | null {
  const rows = db.select().from(proactiveItems).where(and(eq(proactiveItems.deviceId, deviceId), eq(proactiveItems.fingerprint, fingerprint))).orderBy(desc(proactiveItems.saidAt)).all();
  return entryFrom(rows, now);
}

/** The household view for one fingerprint across every robot: told once to the household for tier 2 and below. */
export function householdLedgerFor(fingerprint: string, now: number = Date.now()): LedgerEntry | null {
  const rows = db.select().from(proactiveItems).where(eq(proactiveItems.fingerprint, fingerprint)).orderBy(desc(proactiveItems.saidAt)).all();
  return entryFrom(rows, now);
}

function entryFrom(all: LedgerRow[], now: number): LedgerEntry | null {
  const missedRows = all.filter((row) => row.telling === "missed");
  const rows = all.filter((row) => row.telling !== "missed");
  const latest = rows[0] ?? all[0];
  if (!latest) return null;
  if (rows.length === 0) return { fingerprint: latest.fingerprint, stateKey: latest.stateKey, saidCount: 0, saidToday: 0, heard: false, acknowledged: false, dismissed: false, followUps: 0, lastSaidAt: null, endedSaid: false, missed: missedRows.length, lastMissedAt: Date.parse(missedRows[0]!.saidAt) };
  const since = rows.findIndex((row) => row.telling === "update" || row.telling === "first");
  const current = since >= 0 ? rows.slice(0, since + 1) : rows;
  const today = new Date(now).toDateString();
  return {
    fingerprint: latest.fingerprint, stateKey: latest.stateKey, saidCount: rows.length,
    saidToday: rows.filter((row) => new Date(row.saidAt).toDateString() === today).length,
    heard: current.some((row) => row.heard),
    acknowledged: !!latest.acknowledgedAt, dismissed: !!latest.dismissedAt,
    followUps: current.filter((row) => row.telling === "follow_up").length,
    lastSaidAt: Date.parse(latest.saidAt), endedSaid: rows.some((row) => row.telling === "ended"),
    missed: missedRows.length, lastMissedAt: missedRows[0] ? Date.parse(missedRows[0].saidAt) : null,
  };
}

/** "ok, got it", a touch, a read mark or a turn about it: never said again unless it gets worse. */
export function acknowledge(fingerprint: string, deviceId?: string, now: number = Date.now()): number {
  const where = deviceId ? and(eq(proactiveItems.fingerprint, fingerprint), eq(proactiveItems.deviceId, deviceId)) : eq(proactiveItems.fingerprint, fingerprint);
  return db.update(proactiveItems).set({ acknowledgedAt: new Date(now).toISOString() }).where(where).returning({ id: proactiveItems.id }).all().length;
}
/** "Do not tell me about this again": ends the item for the household until it materially worsens. */
export function dismissItem(fingerprint: string, now: number = Date.now()): number {
  return db.update(proactiveItems).set({ dismissedAt: new Date(now).toISOString(), acknowledgedAt: new Date(now).toISOString() }).where(eq(proactiveItems.fingerprint, fingerprint)).returning({ id: proactiveItems.id }).all().length;
}

/** Last 8 openers said on this robot, newest first. */
export function recentOpeners(deviceId: string): string[] {
  return db.select({ opener: proactiveItems.opener }).from(proactiveItems).where(eq(proactiveItems.deviceId, deviceId)).orderBy(desc(proactiveItems.saidAt)).limit(OPENER_MEMORY).all().map((row) => row.opener).filter(Boolean);
}
export function lastIntent(deviceId: string): Intent | null {
  const row = db.select({ intent: proactiveItems.intent }).from(proactiveItems).where(eq(proactiveItems.deviceId, deviceId)).orderBy(desc(proactiveItems.saidAt)).limit(1).get();
  return (row?.intent as Intent | undefined) ?? null;
}
/** Precursor kinds used on this robot: the last 8 (newest first) and today's. */
export function precursorHistory(deviceId: string, now: number = Date.now()): { lastKinds: string[]; todayKinds: string[] } {
  const rows = db.select({ p: proactiveItems.precursor, at: proactiveItems.saidAt }).from(proactiveItems).where(eq(proactiveItems.deviceId, deviceId)).orderBy(desc(proactiveItems.saidAt)).limit(40).all();
  const today = new Date(now).toDateString();
  return { lastKinds: rows.slice(0, OPENER_MEMORY).map((r) => r.p), todayKinds: rows.filter((r) => new Date(r.at).toDateString() === today).map((r) => r.p) };
}
/** Last time a tier 3 to 5 item was said on this robot (the 10 minute spacing). */
export function lastLowTierSaidAt(deviceId: string): number | null {
  const row = db.select({ at: proactiveItems.saidAt }).from(proactiveItems).where(and(eq(proactiveItems.deviceId, deviceId), inArray(proactiveItems.tier, [3, 4, 5]), ne(proactiveItems.telling, "missed"))).orderBy(desc(proactiveItems.saidAt)).limit(1).get();
  return row ? Date.parse(row.at) : null;
}
/** A line that was sent but missed (nobody looked or answered): kept as a row so a retry in other words is capped at one, never counted as said. */
export function recordMissed(input: Omit<SaidInput, "telling" | "heard">): LedgerRow { return recordSaid({ ...input, telling: "missed", heard: false }); }

/** "What it told you today": the last 24 hours, newest first. Missed lines are not listed. */
export function toldToday(deviceIds: readonly string[], now: number = Date.now()): LedgerRow[] {
  if (deviceIds.length === 0) return [];
  return db.select().from(proactiveItems).where(and(inArray(proactiveItems.deviceId, [...deviceIds]), gte(proactiveItems.saidAt, new Date(now - DAY_MS).toISOString()), ne(proactiveItems.telling, "missed"))).orderBy(desc(proactiveItems.saidAt)).all();
}
