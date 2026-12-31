/** Graded talk-over policy: one monotonic observation in, an immutable state and playback target out. */

import { BACKCHANNEL_SOUNDS } from "../../../shared/backchannels";

export type Evidence = {
  /** Monotonic seconds since the exchange started. */
  t: number;
  voiced: boolean;
  levelDb: number;
  boundary: boolean;
  stop: boolean;
  words?: string[];
};

export type State = {
  t: number;
  onset: number | null;
  quiet: number;
  pressure: number;
  baseline: number;
  pace: number;
  yielded: boolean;
  terminal: boolean;
  pending: boolean;
};

export type ActionEvent = "play" | "trail" | "hold" | "resume" | "drop" | "stop";

export type Action = {
  t: number;
  event: ActionEvent;
  pace: number;
  gain: number;
  pending: boolean;
};

const TICK_MAX = 0.2;
const WAIT_SECONDS = 0.3;
const PRESSURE_TARGET = 0.35;
const PENDING_PRESSURE = 0.3;
const QUIET_RESUME = 0.55;
const DROP_AGE = 2.5;
const PACE_EASE = 0.15;
const SLOWDOWN = 0.08;

const BACKCHANNELS = new Set<string>(BACKCHANNEL_SOUNDS);

export function initialState(): State {
  return {
    t: 0,
    onset: null,
    quiet: 0,
    pressure: 0,
    baseline: -60,
    pace: 1,
    yielded: false,
    terminal: false,
    pending: false,
  };
}

/** True when every supplied word is a filler acknowledgement rather than content. */
function backchannelOnly(words: string[] | undefined): boolean {
  if (!words || words.length === 0) return false;
  const bare = words.map((word) => word.trim().toLowerCase().replace(/[.,!?]+$/u, ""));
  // Some listening sounds are two words ("uh huh"), so the whole line is looked up too.
  return BACKCHANNELS.has(bare.join(" ")) || bare.every((word) => BACKCHANNELS.has(word));
}

/**
 * Advance the policy by one observation.
 *
 * There is a short wait-and-see window, then a leaky pressure integrator that
 * slows delivery while the other speaker keeps talking. Gain is always one.
 */
export function step(state: State, evidence: Evidence): [State, Action] {
  const dt = evidence.t - state.t;
  if (
    !Number.isFinite(evidence.t) ||
    !Number.isFinite(evidence.levelDb) ||
    !(dt > 0 && dt <= TICK_MAX)
  ) {
    throw new Error("Trace time is invalid; supply finite increasing ticks at most 200 ms apart");
  }

  if (state.terminal) {
    return [{ ...state, t: evidence.t }, { t: evidence.t, event: "hold", pace: state.pace, gain: 1, pending: false }];
  }

  if (evidence.stop) {
    return [
      { ...state, t: evidence.t, terminal: true, pending: false },
      { t: evidence.t, event: "stop", pace: state.pace, gain: 1, pending: false },
    ];
  }

  let onset = state.onset;
  const quiet = evidence.voiced ? 0 : state.quiet + dt;
  let baseline = state.baseline;
  if (evidence.voiced && onset === null) {
    onset = evidence.t - dt;
    baseline = evidence.levelDb;
  }
  const age = onset === null ? 0 : evidence.t - onset;

  // Level rises modulate pressure continuously, with a cap against shouting.
  const trend = Math.max(-0.3, Math.min(0.5, (evidence.levelDb - baseline) / 20));
  let pressure = state.pressure;
  const contentful = !backchannelOnly(evidence.words);
  if (evidence.voiced && age > WAIT_SECONDS && contentful) {
    pressure += dt * (1 + trend - 0.6 * pressure);
  } else if (!evidence.voiced) {
    pressure = Math.max(0, pressure - dt * 2.5);
  }

  const target = 1 - SLOWDOWN * Math.min(1, pressure / PRESSURE_TARGET);
  let pace = state.pace + (target - state.pace) * Math.min(1, dt / PACE_EASE);
  if (Math.abs(1 - pace) < 0.0001) pace = 1;

  const pending = evidence.voiced && pressure >= PENDING_PRESSURE && !state.yielded;
  let event: ActionEvent = "play";
  let yielded = state.yielded;
  let terminal = false;

  if (yielded) {
    event = "hold";
    if (age >= DROP_AGE && evidence.voiced) {
      event = "drop";
      terminal = true;
    } else if (quiet >= QUIET_RESUME) {
      event = "resume";
      yielded = false;
      onset = null;
      pressure = 0;
    }
  } else if (pending && evidence.boundary) {
    event = "trail";
    yielded = true;
  }

  if (!yielded && quiet >= QUIET_RESUME) {
    onset = null;
  }

  const next: State = {
    t: evidence.t,
    onset,
    quiet,
    pressure,
    baseline,
    pace,
    yielded,
    terminal,
    pending,
  };
  return [next, { t: evidence.t, event, pace, gain: 1, pending }];
}