// Phase 6, background consolidation (design "Background consolidation"): what a brain does while resting, and nothing more. It MAINTAINS
// and never decides: no reply, alert or promotion waits for it, and no model is called here (a model may propose; rules in code set every
// status, D3). It runs when idle, after an encounter, on triggers, and at least daily, and it yields the moment anybody addresses the robot.
//
// Passes, per run: (1) look for the opposite, (2) decay, demote, expire and prune, (3) retraction cascades, (4) replay of 20 older
// confirmed facts, oldest check first, (5) the "still true?" queue for the curiosity loop. Off until `learning.consolidation.enabled`.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, openQuestions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { getHouseholdSettingValue } from "@/lib/settings";
import { learnedRows, learningOn } from "./evidenceWriter";
import { OPPOSITE_MARK, REPLAY_MARK, markerAt, realEvidence, withMarker } from "./markers";
import { evaluate, settle } from "./promotion";
import { retractCascade } from "./retraction";
import { lastEvidenceAt, saveRow, tombstone, type LearnedRow } from "./rowStore";
import { STILL_TRUE_SOURCE, closeStillTrue, queueStillTrue } from "./stillTrueQueue";
import type { BeliefStatus, FactType } from "./types";

export const CONSOLIDATION_KEY = "learning.consolidation.enabled";
export const consolidationOn = (): boolean => learningOn() && getHouseholdSettingValue(CONSOLIDATION_KEY) === true;

export const REPLAY_PER_RUN = 20;
export const IDLE_MS = 5 * 60_000;
export const DAILY_MS = 24 * 60 * 60_000;

export type Trigger = "encounter_end" | "idle" | "daily" | "contradiction" | "wrong" | "merge" | "split" | "retraction";

export interface RunOptions {
  trigger: Trigger;
  now: string;
  /** Limit to one person (an encounter end or a correction). Absent: everybody. */
  personId?: string;
  /** Checked between rows; true stops the run (an addressed turn or an urgent event outranks upkeep). */
  yieldCheck?: () => boolean;
  replayLimit?: number;
}

export interface RunResult {
  ran: boolean; trigger: Trigger; interrupted: boolean;
  exposed: number; released: number; conflicts: number; demoted: number; expired: number; deleted: number;
  cascaded: number; replayed: number; drift: number; queued: number; closed: number;
}
const blank = (trigger: Trigger): RunResult => ({ ran: false, trigger, interrupted: false, exposed: 0, released: 0, conflicts: 0, demoted: 0, expired: 0, deleted: 0, cascaded: 0, replayed: 0, drift: 0, queued: 0, closed: 0 });

// An addressed turn (rank 2) or an urgent event (rank 1) stops a run; the person's facts are marked dirty for the next idle pass.
let lastBusyMs = 0;
let lastDailyMs = 0;
const dirty = new Set<string>();
export function markBusy(nowMs: number, personId?: string): void { lastBusyMs = nowMs; if (personId) dirty.add(personId); }
export function resetConsolidationState(): void { lastBusyMs = 0; lastDailyMs = 0; dirty.clear(); }

const PAST: Array<[RegExp, string]> = [[/^Speaks /, "Spoke "], [/^Plays /, "Played "], [/^Likes /, "Liked "], [/^Lives /, "Lived "], [/^Makes /, "Made "], [/^Watches /, "Watched "], [/^Uses /, "Used "], [/^Owns /, "Owned "], [/^Prefers /, "Preferred "], [/^Is /, "Was "], [/^Has /, "Had "]];
/** A fact that lapsed is said only in the past tense. A claim in no known shape gets a plain "Formerly:" prefix. */
export function pastTense(text: string): string {
  for (const [re, to] of PAST) if (re.test(text)) return text.replace(re, to);
  const swapped = text.replace(/ (is|has|are) /, (_, w: string) => ` ${w === "is" ? "was" : w === "has" ? "had" : "were"} `);
  return swapped !== text ? swapped : `Formerly: ${text}`;
}

const key = (s: string) => s.trim().toLowerCase().replace(/[.!\s]+$/g, "");
const ids = (raw: string | null): string[] => { try { return raw ? JSON.parse(raw) : []; } catch { return []; } };
const hasContraryEvidence = (r: LearnedRow) => r.evidence.some((e) => e.kind === "contradiction" || e.kind === "prediction_failed");

/** Sibling rows that could contradict a `one`-cardinality fact: a different live value of the same type for the same person. */
function rivals(r: LearnedRow, all: LearnedRow[]): LearnedRow[] {
  if (r.row.cardinality !== "one") return [];
  return all.filter((o) => o.row.id !== r.row.id && o.row.factType === r.row.factType && key(o.text) !== key(r.text) && (o.row.beliefStatus === "candidate" || o.row.beliefStatus === "confirmed"));
}
function linkConflict(a: LearnedRow, b: LearnedRow): boolean {
  let added = false;
  for (const [x, y] of [[a, b], [b, a]] as const) {
    const cur = ids(x.row.conflictsWith);
    if (!cur.includes(y.row.id)) { db.update(memoryRecords).set({ conflictsWith: JSON.stringify([...cur, y.row.id]), hlc: nextHlc() }).where(eq(memoryRecords.id, x.row.id)).run(); added = true; }
  }
  return added;
}

/** One run. Never throws, never calls a model, and does nothing while the flag is off. */
export function runConsolidation(opts: RunOptions): RunResult {
  const out = blank(opts.trigger);
  if (!consolidationOn()) return out;
  out.ran = true;
  const startBusy = lastBusyMs;
  const stop = () => { if (lastBusyMs !== startBusy || opts.yieldCheck?.()) { out.interrupted = true; } return out.interrupted; };
  const now = opts.now;
  try {
    const persons = opts.personId ? [opts.personId] : [...new Set(db.select({ p: memoryRecords.person }).from(memoryRecords).where(isNull(memoryRecords.deletedAt)).all().filter((x) => x.p).map((x) => x.p!))];
    for (const personId of persons) {
      const all = learnedRows(personId);
      for (const r of all) {
        if (stop()) return finish(out, now);
        try { processRow(r, all, now, out); } catch { /* one bad row never stops the pass */ }
      }
    }
    // The queue never keeps a question about a fact that is gone.
    closeOrphans(now, out, opts.personId);
    replay(opts, now, out, stop);
  } catch { /* upkeep is disposable; the next pass retries */ }
  return finish(out, now);
}

function finish(out: RunResult, now: string): RunResult {
  if (out.trigger === "daily") lastDailyMs = Date.parse(now);
  return out;
}

function processRow(r: LearnedRow, all: LearnedRow[], now: string, out: RunResult): void {
  let status = r.row.beliefStatus as BeliefStatus | null;
  if (!status || status === "contradicted" || status === "expired") return;
  const type = r.row.factType as FactType;
  let evidence = r.evidence;
  const real = realEvidence(evidence);

  // 1. Look for the opposite. A candidate nobody has tried to contradict is held by the online rule until this pass has looked.
  if (status === "candidate" && !markerAt(evidence, OPPOSITE_MARK)) {
    const rival = rivals(r, all);
    if (rival.length) {
      for (const o of rival) if (linkConflict(r, o)) out.conflicts++;
    } else {
      evidence = withMarker(evidence, OPPOSITE_MARK, now);
      out.exposed++;
      const v = evaluate({ fact_type: type, belief_status: "candidate", blocked_until: r.row.blockedUntil, evidence }, now);
      if (v.status === "confirmed" && !hasContraryEvidence(r)) { status = "confirmed"; out.released++; saveRow(r, { evidence, status, confidence: v.confidence, now }); r = { ...r, evidence, row: { ...r.row, beliefStatus: "confirmed" } }; }
      else { saveRow(r, { evidence, status, confidence: v.confidence, now }); r = { ...r, evidence }; }
    }
  }

  // 2. Decay, demote, expire, prune. Use alone never refreshes: only evidence moves a fact, and settle reads nothing else.
  const s = settle({ fact_type: type, belief_status: status, blocked_until: r.row.blockedUntil, evidence: realEvidence(r.evidence) }, now, lastEvidenceAt(r.evidence));
  if (s.delete) {
    tombstone(r.row.id, now); closeStillTrue(r.row.id, now);
    out.deleted++; out.cascaded += retractCascade(r.row.person!, r.row.id, now);
  } else if (s.status === "expired") {
    saveRow(r, { text: pastTense(r.text), evidence: r.evidence, status: "expired", now, validTo: now });
    closeStillTrue(r.row.id, now);
    out.expired++; out.cascaded += retractCascade(r.row.person!, r.row.id, now);
  } else if (s.status === "candidate" && status === "confirmed") {
    saveRow(r, { evidence: r.evidence, status: "candidate", now });
    if (queueStillTrue(r.row.person!, r.row.id, r.text, now)) out.queued++;
    out.demoted++;
  }
  void real;
}

function closeOrphans(now: string, out: RunResult, personId?: string): void {
  const open = db.select().from(openQuestions).where(and(eq(openQuestions.source, STILL_TRUE_SOURCE), inArray(openQuestions.status, ["pending", "asked"]))).all();
  for (const q of open) {
    if (personId && q.person !== personId) continue;
    const row = q.subjectId ? db.select().from(memoryRecords).where(eq(memoryRecords.id, q.subjectId)).get() : undefined;
    const gone = !row || row.deletedAt || row.beliefStatus === "expired" || row.beliefStatus === "contradicted";
    if (gone) out.closed += closeStillTrue(q.subjectId ?? "", now);
  }
}

/** Replay: re-score the 20 confirmed facts that were checked longest ago, from their evidence alone, so drift is caught. A replay can demote and correct, never promote. */
function replay(opts: RunOptions, now: string, out: RunResult, stop: () => boolean): void {
  const pool: LearnedRow[] = [];
  const persons = opts.personId ? [opts.personId] : [...new Set(db.select({ p: memoryRecords.person }).from(memoryRecords).where(isNull(memoryRecords.deletedAt)).all().filter((x) => x.p).map((x) => x.p!))];
  for (const p of persons) for (const r of learnedRows(p)) if (r.row.beliefStatus === "confirmed") pool.push(r);
  pool.sort((a, b) => (markerAt(a.evidence, REPLAY_MARK) ?? "").localeCompare(markerAt(b.evidence, REPLAY_MARK) ?? "") || a.row.createdAt.localeCompare(b.row.createdAt) || a.row.id.localeCompare(b.row.id));
  for (const r of pool.slice(0, opts.replayLimit ?? REPLAY_PER_RUN)) {
    if (stop()) return;
    const type = r.row.factType as FactType;
    const v = evaluate({ fact_type: type, belief_status: null, blocked_until: r.row.blockedUntil, evidence: r.evidence }, now);
    const drift = r.row.factConfidence == null || Math.abs(r.row.factConfidence - v.confidence) > 0.005;
    const status: BeliefStatus = v.status === "confirmed" ? "confirmed" : v.status === "contradicted" || v.status === "expired" ? "candidate" : v.status;
    saveRow(r, { evidence: withMarker(r.evidence, REPLAY_MARK, now), status, confidence: v.confidence, now });
    if (status !== "confirmed" && queueStillTrue(r.row.person!, r.row.id, r.text, now)) out.queued++;
    out.replayed++;
    if (drift || status !== "confirmed") out.drift++;
  }
}

/** The runner the server calls once a minute: after 5 quiet minutes with something new, and at least daily. */
export function consolidationTick(nowMs: number): RunResult | null {
  if (!consolidationOn()) return null;
  const iso = new Date(nowMs).toISOString();
  if (dirty.size && nowMs - lastBusyMs >= IDLE_MS) {
    const people = [...dirty]; dirty.clear();
    let last: RunResult | null = null;
    for (const personId of people) last = runConsolidation({ trigger: "idle", now: iso, personId });
    return last;
  }
  if (nowMs - lastDailyMs >= DAILY_MS) return runConsolidation({ trigger: "daily", now: iso });
  return null;
}
