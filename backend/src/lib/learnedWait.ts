// Turn taking that adjusts to whoever is talking to the robot. Kept in memory: a restart starts over.
export type TurnTiming = { silenceTimeoutS: number; sentenceCommitS: number; holdS: number };
export type WaitAdapter = {
  /** The timers for the utterance that is starting. `holdS` is 0 when no end-of-turn model is in use. */
  timing(base: TurnTiming): TurnTiming;
  /** The voice stopped this long and came back inside one utterance. */
  paused(seconds: number): void;
  /** The person started again this soon after the turn before was ended, and it became a turn of its own. */
  followedTurn(gapS: number): void;
};

/** Speech this soon after an ended turn means the wait cut the person off. */
export const EARLY_CUT_IN_S = 2;
const CUT_IN_STEP_S = 0.15;
const CLEAN_STEP_S = 0.03;
const MAX_EXTRA_S = 1.2;
/** Gaps shorter than this are ordinary speech, not a pause. */
const PAUSE_MIN_S = 0.25;
const PAUSE_MARGIN = 1.25;
const MAX_PAUSE_EXTRA_S = 0.8;

type Learned = { extraS: number; pauseS: number };
const learned = new Map<string, Learned>();
export function __resetLearnedWaitForTests(): void { learned.clear(); }

function entryFor(key: string): Learned {
  let entry = learned.get(key);
  if (!entry) {
    if (learned.size > 200) learned.delete(learned.keys().next().value!);
    learned.set(key, (entry = { extraS: 0, pauseS: 0 }));
  }
  return entry;
}

/** Adds the learned extra wait to the hold when there is one, else to the silence timer, and to the finished-sentence shortcut. */
function withExtra(base: TurnTiming, extraS: number): TurnTiming {
  if (extraS <= 0) return base;
  const timing = { ...base, sentenceCommitS: base.sentenceCommitS + extraS };
  return base.holdS > 0 ? { ...timing, holdS: base.holdS + extraS } : { ...timing, silenceTimeoutS: base.silenceTimeoutS + extraS };
}

export function makeWaitAdapter(who: () => { key: string }): WaitAdapter {
  return {
    timing(base) {
      const entry = entryFor(who().key);
      // Room for this speaker's usual mid-sentence pause; a short pauser keeps the normal timers.
      const pauseExtraS = Math.min(MAX_PAUSE_EXTRA_S, entry.pauseS * PAUSE_MARGIN - base.silenceTimeoutS - base.holdS);
      return withExtra(base, Math.max(entry.extraS, pauseExtraS));
    },
    paused(seconds) {
      if (seconds < PAUSE_MIN_S) return;
      const entry = entryFor(who().key);
      entry.pauseS = entry.pauseS === 0 ? seconds : entry.pauseS * 0.7 + seconds * 0.3;
    },
    followedTurn(gapS) {
      const entry = entryFor(who().key);
      entry.extraS = gapS < EARLY_CUT_IN_S ? Math.min(MAX_EXTRA_S, entry.extraS + CUT_IN_STEP_S) : Math.max(0, entry.extraS - CLEAN_STEP_S);
    },
  };
}
