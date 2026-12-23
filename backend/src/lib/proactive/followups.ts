// PROACT-03: follow-up rules and caps. A follow-up is a second telling of the same item, allowed only when the
// person asked, the item is still active and materially changed, a safety item went unacknowledged, or a time-bound
// item was never heard. Plain code over one ledger row; no model.
import type { Item, Tier } from "@/lib/proactive/governor";

export interface LedgerEntry {
  fingerprint: string;
  stateKey: string;
  /** Times the item was said (written from the robot's answer, never from a queued command). */
  saidCount: number;
  /** Tellings on the current calendar day. */
  saidToday: number;
  /** A face was in view while it was said. A yes or no, never who (rule R1). */
  heard: boolean;
  acknowledged: boolean;
  dismissed: boolean;
  /** Follow-ups already said (not counting the first telling or a material update). */
  followUps: number;
  lastSaidAt: number | null;
  /** The short "it has ended" line was already said. */
  endedSaid: boolean;
  /** Lines sent but missed (nobody looked or answered). They are not counted as said; one retry in other words is allowed. */
  missed?: number;
  lastMissedAt?: number | null;
}

export type Telling = "first" | "update" | "follow_up" | "ended";
export type Verdict = { kind: "go"; telling: Telling; reason: string } | { kind: "drop"; reason: string };

export const MISSED_RETRY_MAX = 1;
export const MISSED_RETRY_GAP_MS = 5 * 60_000;
export const SAFETY_FOLLOW_UP_MAX = 2;
export const SAFETY_FOLLOW_UP_GAP_MS = 10 * 60_000;
const TIER2_DAILY_CAP = 3;
const TIER3_FOLLOW_UP_MAX = 1;

/** True when a state key moved in a way that earns a new telling. Any other key change, or none, does not. */
export function materiallyChanged(was: string, now: string): boolean { return was !== now; }

export function followUpVerdict(item: Item, ledger: LedgerEntry | null, now: number, ctx: { tier: Tier; present: boolean }): Verdict {
  const missed = ledger?.missed ?? 0;
  if (ctx.tier >= 3 && ledger && ledger.saidCount === 0 && missed > 0) {
    if (missed > MISSED_RETRY_MAX) return { kind: "drop", reason: "missed_cap" };
    if (ledger.lastMissedAt != null && now - ledger.lastMissedAt < MISSED_RETRY_GAP_MS) return { kind: "drop", reason: "retry_gap" };
    return { kind: "go", telling: "first", reason: "retry_other_words" };
  }
  if (!ledger || ledger.saidCount === 0) return { kind: "go", telling: "first", reason: "first" };
  const changed = materiallyChanged(ledger.stateKey, item.stateKey);
  if (changed) {
    if (ctx.tier === 2 && ledger.saidToday >= TIER2_DAILY_CAP) return { kind: "drop", reason: "daily_cap" };
    // A change reopens an item the person closed ("until it materially worsens").
    return { kind: "go", telling: "update", reason: "material_change" };
  }
  if (ledger.acknowledged || ledger.dismissed) return { kind: "drop", reason: ledger.dismissed ? "dismissed" : "acknowledged" };
  if (!ctx.present) return { kind: "drop", reason: "already_told" };
  const gapOk = ledger.lastSaidAt == null || now - ledger.lastSaidAt >= SAFETY_FOLLOW_UP_GAP_MS;
  switch (ctx.tier) {
    case 1:
      if (ledger.followUps < SAFETY_FOLLOW_UP_MAX && gapOk) return { kind: "go", telling: "follow_up", reason: "safety_unacknowledged" };
      return { kind: "drop", reason: ledger.followUps >= SAFETY_FOLLOW_UP_MAX ? "follow_up_cap" : "follow_up_gap" };
    case 2:
      if (!ledger.heard && ledger.followUps < 1 && ledger.saidToday < TIER2_DAILY_CAP) return { kind: "go", telling: "follow_up", reason: "never_heard" };
      return { kind: "drop", reason: "already_told" };
    case 3:
      if (!ledger.heard && ledger.followUps < TIER3_FOLLOW_UP_MAX && gapOk) return { kind: "go", telling: "follow_up", reason: "never_heard" };
      return { kind: "drop", reason: "already_told" };
    default:
      return { kind: "drop", reason: "already_told" };
  }
}

/** What the robot's `announce` answer does to the ledger. `refused:*` and a failed send leave the item waiting. */
export function ledgerAfterAnnounce(entry: LedgerEntry | null, base: { fingerprint: string; stateKey: string }, result: string, heardBySomeone: boolean, now: number, telling: Telling): LedgerEntry | null {
  if (result !== "said") return entry;
  const prior = entry ?? { fingerprint: base.fingerprint, stateKey: base.stateKey, saidCount: 0, saidToday: 0, heard: false, acknowledged: false, dismissed: false, followUps: 0, lastSaidAt: null, endedSaid: false };
  const sameDay = prior.lastSaidAt != null && new Date(prior.lastSaidAt).toDateString() === new Date(now).toDateString();
  return {
    ...prior,
    stateKey: base.stateKey,
    saidCount: prior.saidCount + 1,
    saidToday: sameDay ? prior.saidToday + 1 : 1,
    heard: prior.heard || heardBySomeone,
    followUps: telling === "follow_up" ? prior.followUps + 1 : telling === "update" ? 0 : prior.followUps,
    // A material update reopens acknowledgement.
    acknowledged: telling === "update" ? false : prior.acknowledged,
    dismissed: telling === "update" ? false : prior.dismissed,
    lastSaidAt: now,
    endedSaid: prior.endedSaid || telling === "ended",
  };
}
