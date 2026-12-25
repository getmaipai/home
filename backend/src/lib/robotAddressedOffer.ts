// Talk timing step 3: the offer state. One pending offered line per robot, accepted by the same voice speaking again or by a held look.
import { SAME_DIRECTION_RAD, type AddressedVerdict } from "@/lib/robotAddressed";

const TWO_PI = Math.PI * 2;
// Every number below is a starting value, unmeasured.
export const OFFER_TIMING = { acceptMs: 2000, gestureLeadMs: 1000, lineGraceMs: 4000, msPerChar: 65,
  offerGapMs: 20_000, offerWindowMs: 600_000, offerMaxPerWindow: 3, unacceptedRun: 2, directionMuteMs: 300_000, noticeGapMs: 30_000 };
export type OfferTiming = typeof OFFER_TIMING;
export interface OfferTimingNumbers { acceptMs: number; gestureLeadMs: number; lineGraceMs: number; msPerChar: number; offerGapMs: number; offerWindowMs: number; offerMaxPerWindow: number; unacceptedRun: number; directionMuteMs: number; noticeGapMs: number }
export interface PendingOffer { text: string; atMs: number; directionRad?: number; /** The words were a kept clip, not something said to the robot just now. */ clip?: boolean }
export interface OfferLine { text: string; nowMs: number; verdict: AddressedVerdict; broadcast?: boolean; directionRad?: number; startedAtMs?: number; /** The line is a kept clip. */ clip?: boolean }
export type OfferLineResult =
  | { action: "answer"; texts: string[]; accepted: boolean; /** The held words that were joined to this line came from a kept clip. */ heldClip?: boolean; reason: "addressed" | "offer_accepted" | "offer_accepted_facing" }
  | { action: "offer"; bearingRad?: number; reason: "offer" }
  | { action: "notice"; bearingRad?: number; reason: "notice" }
  | { action: "ignore"; reason: "verdict" | "broadcast" | "offer_pending" | "direction_muted" | "offer_gap" | "offer_window" | "notice_gap" };
export interface OfferState {
  onLine(line: OfferLine): OfferLineResult;
  onFacing(nowMs: number, held: boolean): OfferLineResult | null;
  expire(nowMs: number): PendingOffer | null;
  /** Forgets the pending offer and its words without counting it as unaccepted: an offer made for a kept clip that nobody took up. */
  discard(): void;
  pending(): PendingOffer | null;
  /** Everything the state holds, for tests and diagnostics. */
  snapshot(): { pending: PendingOffer | null; directions: DirectionEntry[]; givenAtMs: number[]; lastNoticeMs: number | undefined };
}

function sameDirection(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined || b === undefined) return true;
  return circularDistance(a, b) <= SAME_DIRECTION_RAD;
}

function lapseIfStale(pending: PendingOffer | null, nowMs: number, lapseDeadlineOf: (p: PendingOffer) => number, countUnaccepted: (atMs: number, dir: number | undefined) => void): PendingOffer | null {
  if (!pending || nowMs <= lapseDeadlineOf(pending)) return null;
  countUnaccepted(lapseDeadlineOf(pending), pending.directionRad);
  return pending;
}

const copyPending = (pending: PendingOffer | null): PendingOffer | null =>
  pending === null ? null : pending.directionRad === undefined ? { text: pending.text, atMs: pending.atMs } : { ...pending };

export interface DirectionEntry { directionRad: number; run: number; mutedUntilMs: number }

function circularDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % TWO_PI;
  return Math.min(d, TWO_PI - d);
}

export function makeOfferState(timing?: Partial<OfferTiming>): OfferState {
  const t: OfferTimingNumbers = { ...OFFER_TIMING, ...timing };
  let pending: PendingOffer | null = null;
  const directions: DirectionEntry[] = [];
  const givenAtMs: number[] = [];
  let lastNoticeMs: number | undefined;
  const acceptDeadlineOf = (p: PendingOffer) => p.atMs + t.acceptMs + t.gestureLeadMs;
  const lapseDeadlineOf = (p: PendingOffer) => acceptDeadlineOf(p) + t.lineGraceMs;
  const lineStartMs = (line: OfferLine) => line.startedAtMs ?? line.nowMs - line.text.length * t.msPerChar;

  function findEntry(directionRad: number): DirectionEntry | undefined {
    return directions.find((entry) => circularDistance(entry.directionRad, directionRad) <= SAME_DIRECTION_RAD);
  }

  function countUnaccepted(atMs: number, directionRad: number | undefined): void {
    if (directionRad === undefined) return;
    let entry = findEntry(directionRad);
    if (!entry) {
      entry = { directionRad, run: 0, mutedUntilMs: 0 };
      directions.push(entry);
      while (directions.length > 16) directions.shift();
    }
    entry.run += 1;
    if (entry.run >= t.unacceptedRun) { entry.mutedUntilMs = atMs + t.directionMuteMs; entry.run = 0; }
  }

  function clearDirection(directionRad: number | undefined): void {
    if (directionRad === undefined) return;
    const entry = findEntry(directionRad);
    if (!entry) return;
    entry.run = 0;
    entry.mutedUntilMs = 0;
  }

  function isMuted(nowMs: number, directionRad: number | undefined): boolean {
    if (directionRad === undefined) return false;
    const entry = findEntry(directionRad);
    return entry !== undefined && entry.mutedUntilMs > nowMs;
  }

  function lapse(nowMs: number): PendingOffer | null {
    const lapsed = lapseIfStale(pending, nowMs, lapseDeadlineOf, countUnaccepted);
    if (lapsed) pending = null;
    return lapsed;
  }

  function onLine(line: OfferLine): OfferLineResult {
    lapse(line.nowMs);
    if (pending && sameDirection(pending.directionRad, line.directionRad)) {
      if (line.verdict === "ignore" && line.broadcast === true) {
        countUnaccepted(line.nowMs, pending.directionRad);
        pending = null;
        return { action: "ignore", reason: "broadcast" };
      }
      if (lineStartMs(line) <= acceptDeadlineOf(pending)) {
        const accepted = pending;
        pending = null;
        clearDirection(accepted.directionRad);
        return { action: "answer", texts: [accepted.text, line.text], accepted: true, ...(accepted.clip === true ? { heldClip: true } : {}), reason: "offer_accepted" };
      }
      countUnaccepted(line.nowMs, pending.directionRad);
      pending = null;
    }
    switch (line.verdict) {
      case "answer": {
        clearDirection(line.directionRad);
        pending = null;
        return { action: "answer", texts: [line.text], accepted: false, reason: "addressed" };
      }
      case "ignore":
        return { action: "ignore", reason: "verdict" };
      case "notice": {
        if (pending) return { action: "ignore", reason: "offer_pending" };
        if (lastNoticeMs !== undefined && line.nowMs - lastNoticeMs < t.noticeGapMs) return { action: "ignore", reason: "notice_gap" };
        lastNoticeMs = line.nowMs;
        return line.directionRad === undefined ? { action: "notice", reason: "notice" } : { action: "notice", bearingRad: line.directionRad, reason: "notice" };
      }
      case "offer": {
        if (pending) return { action: "ignore", reason: "offer_pending" };
        if (isMuted(line.nowMs, line.directionRad)) return { action: "ignore", reason: "direction_muted" };
        const lastGiven = givenAtMs.at(-1);
        if (lastGiven !== undefined && line.nowMs - lastGiven < t.offerGapMs) return { action: "ignore", reason: "offer_gap" };
        const recent = givenAtMs.filter((atMs) => line.nowMs - atMs < t.offerWindowMs);
        if (recent.length >= t.offerMaxPerWindow) return { action: "ignore", reason: "offer_window" };
        pending = line.directionRad === undefined ? { text: line.text, atMs: line.nowMs } : { text: line.text, atMs: line.nowMs, directionRad: line.directionRad };
        if (line.clip === true) pending.clip = true;
        givenAtMs.push(line.nowMs);
        while (givenAtMs.length > 0 && line.nowMs - (givenAtMs[0] ?? 0) >= t.offerWindowMs) givenAtMs.shift();
        return line.directionRad === undefined ? { action: "offer", reason: "offer" } : { action: "offer", bearingRad: line.directionRad, reason: "offer" };
      }
    }
  }

  return {
    onLine,
    onFacing(nowMs: number, held: boolean): OfferLineResult | null {
      lapse(nowMs);
      if (pending && held && nowMs <= acceptDeadlineOf(pending)) {
        const accepted = pending;
        pending = null;
        clearDirection(accepted.directionRad);
        return { action: "answer", texts: [accepted.text], accepted: true, reason: "offer_accepted_facing" };
      }
      return null;
    },
    expire(nowMs: number): PendingOffer | null {
      return copyPending(lapse(nowMs));
    },
    discard(): void {
      const held = pending;
      pending = null;
      const at = held ? givenAtMs.lastIndexOf(held.atMs) : -1;
      if (at >= 0) givenAtMs.splice(at, 1); // the offer was never taken up and counts for nothing, not even against the rate limit
    },
    snapshot() { return { pending: copyPending(pending), directions: directions.map((d) => ({ ...d })), givenAtMs: [...givenAtMs], lastNoticeMs }; },
    pending(): PendingOffer | null {
      return copyPending(pending);
    },
  };
}

const states = new Map<string, OfferState>();

export function offerStateFor(deviceId: string): OfferState {
  let state = states.get(deviceId);
  if (!state) {
    state = makeOfferState();
    states.set(deviceId, state);
  }
  return state;
}

export function resetOfferStates(): void {
  states.clear();
}
