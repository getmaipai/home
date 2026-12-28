// STATE-02: the look-out ladder, as a housemate would climb it. A state guess and the person's own dial become a step:
// 0 notice only, 1 body language, 2 an ambient gesture, 3 one indirect line, 4 a direct ask with an easy way out, 5 act for
// them (tell a named carer). Mostly 0 to 2. "I'm fine" drops it to 0; others in the room cap it at 2; danger jumps to 4 or 5.
// A state is never named aloud: the line speaks to the moment or makes an offer.
import { STATE_REMARKS_ALLOWED } from "@/lib/proactive/stateGate";
import type { Confidence, StateGuess, StateSignal } from "@/lib/proactive/personState";
import { isChildBand } from "@/lib/audience";

export type Step = 0 | 1 | 2 | 3 | 4 | 5;
export type Lookout = "company" | "gentle" | "look_out" | "straight";
export interface OptIns { phone: boolean; sitting: boolean; meals: boolean; medicine: boolean }

export interface LadderInput {
  guess: StateGuess;
  band: "adult" | "teen" | "child";
  lookout: Lookout;
  optIns: OptIns;
  othersPresent: boolean;
  /** "I'm fine", "leave it" or a wave-off in this stretch. */
  waveOff: boolean;
  /** The ledger says it already checked about this signal in this stretch. */
  checkedThisStretch: boolean;
  /** Indirect lines ignored today. */
  ignoredToday: number;
  /** The person answered or looked back at the step below. */
  engaged: boolean;
  /** Override for tests only; production reads `STATE_REMARKS_ALLOWED`. */
  remarksAllowed?: boolean;
}

export const DANGER: ReadonlySet<StateSignal> = new Set(["fall", "cry_for_help", "no_answer"]);
const LOOKOUT_CAP: Record<Lookout, Step> = { company: 1, gentle: 3, look_out: 4, straight: 4 };
const CONF_CAP: Record<Confidence, Step> = { low: 1, medium: 3, high: 4 };
/** The most a signal ever reaches without the person engaging, from the design table. */
const SIGNAL_CAP: Partial<Record<StateSignal, Step>> = { crying: 2, angry: 2, arriving_upset: 2, happy: 3, bored: 3, struggling: 3, sad: 3, lonely: 3, exhausted: 3, sick: 3, up_late: 3, long_silence: 4, child_up_late: 4, sitting_long: 4, phone_long: 4, skipped_meal: 3 };
/** Duration nudges exist only when the person opted in. */
const NEEDS_OPT_IN: Partial<Record<StateSignal, keyof OptIns>> = { phone_long: "phone", sitting_long: "sitting", skipped_meal: "meals" };

export function stateStep(input: LadderInput): Step {
  const { guess } = input;
  if (DANGER.has(guess.signal)) {
    // A fall asks first. No answer, or a cry for help, goes to the care path (tell a named carer). Never gated by the remark switch.
    return guess.signal === "fall" ? (input.waveOff && !input.engaged ? 4 : 4) : 5;
  }
  if (input.checkedThisStretch || input.waveOff) return 0;
  const opt = NEEDS_OPT_IN[guess.signal];
  if (opt && !input.optIns[opt]) return 0;
  let cap: number = Math.min(CONF_CAP[guess.confidence], LOOKOUT_CAP[input.lookout], SIGNAL_CAP[guess.signal] ?? 3);
  // A child's profile is looked after by a parent's dial: body and room only, never a line about their state.
  if (isChildBand(input.band) && guess.signal !== "child_up_late") cap = Math.min(cap, 1);
  if (input.othersPresent) cap = Math.min(cap, 2);
  if (input.ignoredToday >= 2) cap = Math.min(cap, 2);
  if (!(input.remarksAllowed ?? STATE_REMARKS_ALLOWED) && guess.signal !== "child_up_late") cap = Math.min(cap, 2);
  // Phone and sitting nudges go straight only with "tell me straight"; otherwise at most one indirect line.
  if ((guess.signal === "phone_long" || guess.signal === "sitting_long") && input.lookout !== "straight") cap = Math.min(cap, 3);
  // A direct ask (4) needs the person to have engaged with step 3, or high confidence.
  if (cap >= 4 && !input.engaged && guess.confidence !== "high") cap = 3;
  return Math.max(0, cap) as Step;
}

/** The governor source name and tier for a signal: one table, so a state source cannot raise its own tier. */
export const STATE_SOURCES: Readonly<Record<StateSignal, string>> = {
  fall: "state.fall", cry_for_help: "state.fall", no_answer: "state.fall", child_up_late: "state.child_late",
  sick: "state.care", exhausted: "state.care", skipped_meal: "state.care", struggling: "state.care", up_late: "state.care", sitting_long: "state.duration", phone_long: "state.duration", long_silence: "state.silence",
  sad: "state.social", crying: "state.social", angry: "state.social", lonely: "state.social", bored: "state.social", happy: "state.social", arriving_upset: "state.social",
};
