// Talk timing, step 4: the addressed gate's decision log, in the one hub database (robot_addressed_decisions).
// Numbers and reason codes only. No audio, and no words: a line the robot did not answer is never kept in any form.
// Retention: 30 days, pruned at most once an hour on write. A restart keeps the rows (they hold no words), unlike
// step 2's hour of sightings, because the counts only mean something over days.
import { and, asc, desc, eq, gte, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { robotAddressedDecisions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { followUpOffsetMs, TUNER_LABELS_USED } from "@/lib/robotAddressedTuner";
import type { DecisionLabel } from "@/lib/robotAddressedLabels";

export const DECISION_LOG_RETENTION_MS = 30 * 24 * 60 * 60_000;
const PRUNE_EVERY_MS = 60 * 60_000;
let lastPruneAt = 0;

export interface DecisionRecord {
  deviceId: string;
  nowMs: number;
  step: "ignore" | "notice" | "offer" | "answer";
  reason: string;
  cues: string[];
  judged: boolean;
  judge?: { style: string; couldBeForMe: string; nameUse: string };
  decisionMs: number;
  followUpMs: number;
}

export function recordDecision(record: DecisionRecord): string {
  const id = `rad-${record.nowMs.toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  db.insert(robotAddressedDecisions).values({
    id, deviceId: record.deviceId, at: new Date(record.nowMs).toISOString(), step: record.step, reason: record.reason, cues: record.cues,
    judged: record.judged, judgeStyle: record.judge?.style ?? null, judgeCouldBe: record.judge?.couldBeForMe ?? null, judgeNameUse: record.judge?.nameUse ?? null,
    decisionMs: Math.max(0, Math.round(record.decisionMs)), followUpMs: Math.round(record.followUpMs),
    provenance: "Recorded by the addressed gate", hlc: nextHlc(),
  }).run();
  if (record.nowMs - lastPruneAt >= PRUNE_EVERY_MS) {
    lastPruneAt = record.nowMs;
    db.delete(robotAddressedDecisions).where(lt(robotAddressedDecisions.at, new Date(record.nowMs - DECISION_LOG_RETENTION_MS).toISOString())).run();
  }
  return id;
}

export function labelRecordedDecision(id: string, label: DecisionLabel, nowMs: number): void {
  db.update(robotAddressedDecisions).set({ label, labelAt: new Date(nowMs).toISOString() }).where(eq(robotAddressedDecisions.id, id)).run();
}

/** The follow-up window offset the recent labels of this robot ask for, in milliseconds. */
export function tunedOffsetMs(deviceId: string): number {
  const rows = db.select({ label: robotAddressedDecisions.label, reason: robotAddressedDecisions.reason }).from(robotAddressedDecisions)
    .where(and(eq(robotAddressedDecisions.deviceId, deviceId), eq(robotAddressedDecisions.tuned, true), sql`${robotAddressedDecisions.label} is not null`))
    .orderBy(desc(robotAddressedDecisions.at)).limit(TUNER_LABELS_USED).all().reverse();
  return followUpOffsetMs(rows.map((row) => ({ label: row.label === "miss" || row.label === "false_reply" ? row.label : null, reason: row.reason })));
}

/** Puts the tuning back to the defaults. The counts keep the rows. Returns how many labels were dropped from the tuner. */
export function resetTuning(deviceId: string): number {
  const where = and(eq(robotAddressedDecisions.deviceId, deviceId), eq(robotAddressedDecisions.tuned, true), sql`${robotAddressedDecisions.label} is not null`);
  const dropped = db.select({ id: robotAddressedDecisions.id }).from(robotAddressedDecisions).where(where).all().length;
  db.update(robotAddressedDecisions).set({ tuned: false }).where(where).run();
  return dropped;
}

export interface DayCounts { day: string; decisions: number; answers: number; falseReplies: number; misses: number }

/** Per UTC day, newest first: decisions, answers, false replies and misses for one robot. */
export function countsPerDay(deviceId: string, days: number, nowMs: number): DayCounts[] {
  const since = new Date(nowMs - days * 24 * 60 * 60_000).toISOString();
  const rows = db.select({ at: robotAddressedDecisions.at, step: robotAddressedDecisions.step, label: robotAddressedDecisions.label }).from(robotAddressedDecisions)
    .where(and(eq(robotAddressedDecisions.deviceId, deviceId), gte(robotAddressedDecisions.at, since))).orderBy(asc(robotAddressedDecisions.at)).all();
  const byDay = new Map<string, DayCounts>();
  for (const row of rows) {
    const day = row.at.slice(0, 10);
    const entry = byDay.get(day) ?? { day, decisions: 0, answers: 0, falseReplies: 0, misses: 0 };
    entry.decisions += 1;
    if (row.step === "answer") entry.answers += 1;
    if (row.label === "false_reply") entry.falseReplies += 1;
    if (row.label === "miss") entry.misses += 1;
    byDay.set(day, entry);
  }
  return [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day));
}

export function __resetDecisionLogPruneForTests(): void { lastPruneAt = 0; }
