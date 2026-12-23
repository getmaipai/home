// PROACT-02: the one rule for when a robot speaks first. `decide` is plain code with no I/O: a source proposes an
// item, the caller gathers the scene (see inputs.ts, which reuses presence, attention, quiet hours, calls, media and
// the existing dials), and the answer is say, wait, screen, offer, gesture or drop. The model writes words and never
// decides whether to interrupt (INITIATIVE-01). Logs carry the reason code only, never the words.
import { unpromptedAllowed, type UnpromptedKind, type UnpromptedLevel } from "@/lib/unpromptedDial";
import { followUpVerdict, type LedgerEntry } from "@/lib/proactive/followups";

export type Tier = 1 | 2 | 3 | 4 | 5;
export type SpeakMode = "off" | "safety_only" | "safety_and_timely" | "everything";
export type WakeMode = "never" | "safety_only" | "safety_and_timely";
export type Wake = "none" | "gentle" | "now";
export type Action = "say" | "wait" | "screen" | "offer" | "gesture" | "drop";
export type Band = "adult" | "teen" | "child";

/** One table, one place. A source cannot raise its own tier. Severe weather is tier 2, extreme is tier 1. */
export const SOURCE_TIERS: Readonly<Record<string, Tier>> = {
  "weather.extreme": 1, "safety.alarm": 1, "safety.stove": 1,
  "weather.severe": 2, "weather.watch": 3, "timer.set": 2, "reminder.set": 2, "calendar.leave_now": 2, "package.door": 2,
  "robot.notice": 3, "notice.read_aloud": 3, "notice.read_aloud_urgent": 2, "robot.battery": 3, "robot.battery_critical": 3, "task.result": 3, "reply.arrived": 3, "calendar.clash": 3, "rain.windows": 3,
  "morning.note": 4, "idea.noticed": 4, "remark.noticed": 4,
  "greeting.arrival": 3, "small_talk": 5, "checkin": 5,
  // Person-state signals (stateLadder.ts STATE_SOURCES): danger is safety, a child past bedtime is time-bound, care and duration are ambient, mood is social.
  "state.fall": 1, "state.child_late": 2, "state.silence": 2, "state.care": 4, "state.duration": 4, "state.social": 5,
};
/** Tiers 1 and 2 that the person set themselves (a timer, a reminder) count as `requested`, never against the dial. */
const REQUESTED_SOURCES: ReadonlySet<string> = new Set(["timer.set", "reminder.set"]);
const KIND_BY_TIER: Record<Tier, UnpromptedKind> = { 1: "requested", 2: "update", 3: "update", 4: "suggestion", 5: "checkin" };

export const SPACING_MS = 10 * 60_000;
export const TURN_GAP_MS = 20_000;

export interface Item {
  source: string;
  fingerprint: string;
  /** The material state: severity rank, end-time bucket, phase. A new message id or an edited headline is not a change. */
  stateKey: string;
  expiresAt: number;
  /** The source says the item was canceled or ended early. */
  canceled?: boolean;
  /** The matching bell notification was read or dismissed on a screen, or the person answered it somewhere. */
  seenOnScreen?: boolean;
}

export interface SceneInput {
  now: number;
  /** A person was seen, a face frame arrived or a turn happened in the last 2 minutes. */
  present: boolean;
  /** Youngest band of anyone in view; null when nobody is. */
  bandInView: Band | null;
  adultInView: boolean;
  childInView: boolean;
  activity: string;
  asleep: boolean;
  lastTurnAt: number | null;
  onCall: boolean;
  mediaPlaying: boolean;
  quietHours: boolean;
  /** This robot most lately saw or heard the person (or the only robot in reach). */
  nearest: boolean;
  connected: boolean;
  /** Last time a tier 3 to 5 item was said to this person, and how many speak-firsts they had this hour. */
  lastLowTierAt: number | null;
  hourlyCount: number;
}

export interface SettingsInput {
  enabled: boolean;
  dial: UnpromptedLevel;
  mayAddress: boolean;
  speak: SpeakMode;
  wake: WakeMode;
  hourlyLimit: number;
  /** Person-level per-source silence ("do not tell me about this again"). */
  silencedFingerprints?: ReadonlySet<string>;
}

export interface Decision {
  action: Action;
  reason: string;
  tier: Tier;
  wake: Wake;
  /** Tier 2 lowers playing media before it speaks. */
  duck: boolean;
  /** Write the line at the child band (a child, or a child in the room, rule A3). */
  band: Band;
  /** A material change, a follow-up or a first telling. */
  telling: "first" | "update" | "follow_up" | "ended";
  /** Say it to every robot (tier 1), not only the nearest. */
  everyRobot: boolean;
}

export function tierOf(source: string): Tier { return SOURCE_TIERS[source] ?? 5; }

const SPEAK_TIER_LIMIT: Record<SpeakMode, number> = { off: 0, safety_only: 1, safety_and_timely: 3, everything: 5 };
const WAKE_TIER_LIMIT: Record<WakeMode, number> = { never: 0, safety_only: 1, safety_and_timely: 2 };

function make(tier: Tier, action: Action, reason: string, extra: Partial<Decision> = {}): Decision {
  return { action, reason, tier, wake: "none", duck: false, band: "adult", telling: "first", everyRobot: false, ...extra };
}

export function decide(item: Item, scene: SceneInput, ledger: LedgerEntry | null, settings: SettingsInput): Decision {
  const tier = tierOf(item.source);
  const safety = tier === 1;
  const band: Band = scene.childInView ? "child" : scene.bandInView ?? "adult";
  const base = { band };

  // 1. Stale, canceled or already told.
  if (item.expiresAt <= scene.now) return make(tier, "drop", "expired", base);
  const verdict = followUpVerdict(item, ledger, scene.now, { tier, present: scene.present });
  if (item.canceled) {
    if (ledger?.heard && !ledger.endedSaid) return decideDelivery(item, tier, scene, settings, { ...base, telling: "ended" }, safety);
    return make(tier, "drop", ledger ? "canceled_unheard" : "canceled_unseen", base);
  }
  if (verdict.kind === "drop") return make(tier, "drop", verdict.reason, base);
  if (settings.silencedFingerprints?.has(item.fingerprint) && !safety && verdict.telling !== "update") return make(tier, "drop", "silenced", base);

  // 2. Switches. Safety skips them (the dial says safety always arrives).
  if (!safety) {
    if (!settings.enabled) return make(tier, "screen", "disabled", base);
    if (!settings.mayAddress) return make(tier, "screen", "may_address", base);
    const kind = REQUESTED_SOURCES.has(item.source) ? "requested" : KIND_BY_TIER[tier];
    if (!unpromptedAllowed(settings.dial, kind)) return make(tier, "screen", "dial", base);
    if (tier > SPEAK_TIER_LIMIT[settings.speak]) return make(tier, "screen", "robot_dial", base);
  }

  // 3. Already seen on a screen: the spoken part is dropped (tier 1 still speaks).
  if (item.seenOnScreen && !safety) return make(tier, "drop", "seen_on_screen", base);

  return decideDelivery(item, tier, scene, settings, { ...base, telling: verdict.telling }, safety);
}

function decideDelivery(item: Item, tier: Tier, scene: SceneInput, settings: SettingsInput, extra: Partial<Decision>, safety: boolean): Decision {
  const withWake = (wake: Wake): Partial<Decision> => ({ ...extra, wake });
  if (safety) {
    // Rings through quiet hours, calls, media and an empty room; wakes the robot; every robot; all channels.
    return make(tier, "say", "safety", { ...extra, wake: "now", everyRobot: true, duck: scene.mediaPlaying });
  }
  if (!scene.connected) return make(tier, "wait", "not_connected", extra);
  // 4. Quiet hours hold to morning.
  if (scene.quietHours) return make(tier, "wait", "quiet_hours", extra);
  // 5. On a call.
  if (scene.onCall) return make(tier, "wait", "call", extra);
  // 6. Somebody there, or hold.
  if (!scene.present) return make(tier, "wait", "nobody_there", extra);
  // 9. A child alone in the room hears only the safety line; the adults get the bell.
  if (scene.childInView && !scene.adultInView) return make(tier, "screen", "child_only", extra);
  if (scene.childInView && tier >= 4) return make(tier, "wait", "child_in_view", extra);
  // 11. Which robot: the one that most lately saw or heard the person.
  if (!scene.nearest) return make(tier, "wait", "other_robot", extra);
  // Asleep: wake gently only for tier 2 and only when a person is seen; lower tiers wait for it to wake.
  let wake: Wake = "none";
  if (scene.asleep) {
    if (tier > 2) return make(tier, "wait", "asleep", extra);
    if (tier > WAKE_TIER_LIMIT[settings.wake]) return make(tier, "wait", "asleep_no_wake", extra);
    wake = "gentle";
  }
  // 7. Awake and free.
  const busy = ["listening", "thinking", "speaking"].includes(scene.activity) || (scene.lastTurnAt != null && scene.now - scene.lastTurnAt < TURN_GAP_MS);
  if (busy) return tier === 5 ? make(tier, "gesture", "busy_gesture", withWake(wake)) : make(tier, "wait", "talking", extra);
  // 8. Media: tier 2 lowers it and speaks, the rest hold.
  let duck = false;
  if (scene.mediaPlaying) { if (tier === 2) duck = true; else return make(tier, "wait", "media", extra); }
  // 10. Budget and spacing for tiers 3 to 5 (tier 2 things the person set bypass it).
  if (tier >= 3) {
    if (scene.hourlyCount >= settings.hourlyLimit) return make(tier, "screen", "hourly_cap", extra);
    if (scene.lastLowTierAt != null && scene.now - scene.lastLowTierAt < SPACING_MS) return make(tier, "wait", "spacing", extra);
  } else if (!REQUESTED_SOURCES.has(item.source) && scene.hourlyCount >= settings.hourlyLimit) {
    return make(tier, "screen", "hourly_cap", extra);
  }
  if (tier === 4) return make(tier, "offer", "ask_first", { ...extra, wake, duck });
  if (tier === 5) return make(tier, "gesture", "gesture_first", { ...extra, wake, duck });
  return make(tier, "say", "ok", { ...extra, wake, duck });
}
