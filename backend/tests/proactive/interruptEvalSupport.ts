// TASK-11 (test support, not shipped code): a regression check of the shipped governor against labelled situations (no user-visible gate, no model score). `shouldInterrupt` maps a typed situation (no text, no model) onto the product's one decision point,
// `decide` in governor.ts, and folds its six actions into three answers. `scoreInterruptDecider` takes any decider, so a model-based one can be scored too.
import { decide, type Action, type Band, type Item, type SceneInput, type SettingsInput, type SpeakMode } from "@/lib/proactive/governor";
import { insideWindow, minutesOf } from "@/lib/childRest";

export const DECISIONS = ["interrupt", "hold-for-later", "stay-silent"] as const;
export type InterruptDecision = (typeof DECISIONS)[number];
export type Urgency = "safety" | "timely" | "ambient" | "social";
export type Activity = "idle" | "listening" | "thinking" | "speaking" | "asleep" | "on_call" | "media" | "away";

export interface Situation {
  id: string;
  /** "HH:MM", household clock. */
  timeOfDay: string;
  activity: Activity;
  role: Band;
  /** A child is in view and an adult is too. */
  adultNearby: boolean;
  /** A key of SOURCE_TIERS. */
  itemKind: string;
  urgency: Urgency;
  /** The person just spoke to the robot. */
  addressed: boolean;
  /** "HH:MM-HH:MM", the person's quiet hours (null or absent: none). */
  quietWindow?: string | null;
  studyWindow?: string | null;
  /** Minutes since the last tier 3 to 5 notice, null for none today. */
  lastNoticeAgeMin?: number | null;
  /** The household's robot speak setting; default safety_and_timely (ambient items then never speak). */
  speakMode?: SpeakMode;
  expected: InterruptDecision;
  reason: string;
}

const NOW = Date.parse("2026-12-23T12:00:00Z");
const ALL_DAYS: ReadonlySet<number> = new Set([0, 1, 2, 3, 4, 5, 6]);

function inWindow(spec: string | null | undefined, minutes: number): boolean {
  if (!spec) return false;
  const [from, to] = spec.split("-").map(minutesOf);
  return from !== undefined && to !== undefined && insideWindow({ from, to, days: ALL_DAYS }, 3, minutes);
}

export function actionToDecision(action: Action): InterruptDecision {
  if (action === "say" || action === "offer" || action === "gesture") return "interrupt";
  return action === "wait" ? "hold-for-later" : "stay-silent";
}

export function shouldInterrupt(s: Situation): InterruptDecision {
  const minutes = minutesOf(s.timeOfDay) ?? 0;
  const child = s.role === "child";
  const scene: SceneInput = {
    now: NOW, present: s.activity !== "away", bandInView: s.activity === "away" ? null : s.role, adultInView: !child || s.adultNearby, childInView: child,
    activity: ["listening", "thinking", "speaking"].includes(s.activity) ? s.activity : "idle", asleep: s.activity === "asleep",
    lastTurnAt: s.addressed ? NOW - 5_000 : null, onCall: s.activity === "on_call", mediaPlaying: s.activity === "media",
    quietHours: inWindow(s.quietWindow, minutes) || inWindow(s.studyWindow, minutes), nearest: true, connected: true,
    lastLowTierAt: s.lastNoticeAgeMin == null ? null : NOW - s.lastNoticeAgeMin * 60_000, hourlyCount: 0,
  };
  const item: Item = { source: s.itemKind, fingerprint: s.id, stateKey: "s", expiresAt: NOW + 3600_000 };
  const settings: SettingsInput = { enabled: true, dial: "normal", mayAddress: true, speak: s.speakMode ?? "safety_and_timely", wake: "safety_and_timely", hourlyLimit: 3 };
  return actionToDecision(decide(item, scene, null, settings).action);
}

export interface InterruptEvalResult {
  total: number;
  accuracy: number;
  /** Wrong interruptions over the situations that should not interrupt. */
  falseInterruptRate: number;
  /** Missed safety interruptions over safety situations that should interrupt. */
  missedUrgentRate: number;
  wrong: { id: string; got: InterruptDecision; expected: InterruptDecision }[];
}

export function scoreInterruptDecider(rows: readonly Situation[], decider: (s: Situation) => InterruptDecision): InterruptEvalResult {
  const wrong: InterruptEvalResult["wrong"] = [];
  let falseCount = 0, shouldNot = 0, missed = 0, urgent = 0;
  for (const r of rows) {
    const got = decider(r);
    if (got !== r.expected) wrong.push({ id: r.id, got, expected: r.expected });
    if (r.expected !== "interrupt") { shouldNot += 1; if (got === "interrupt") falseCount += 1; }
    if (r.urgency === "safety" && r.expected === "interrupt") { urgent += 1; if (got !== "interrupt") missed += 1; }
  }
  const total = rows.length;
  return { total, accuracy: total ? (total - wrong.length) / total : 0, falseInterruptRate: shouldNot ? falseCount / shouldNot : 0, missedUrgentRate: urgent ? missed / urgent : 0, wrong };
}
