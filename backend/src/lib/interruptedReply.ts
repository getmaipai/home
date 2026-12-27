import { setBounded } from "@/lib/boundedMap";
// DUPLEX-06 (docs/design/full-duplex-voice-2026-10-24.md): when a spoken reply is cut in on, the part Home had released but the person
// did not hear is kept for the turns that follow, so Home can answer what was said and then pick the story back up. It stays until the next
// reply is reported heard to its end, or until two turns have read it and the moment has passed.
// Memory only, never stored and never logged (rule 6a: the stored reply stays the heard prefix, owner's rule 2026-10-14). The text
// already passed the output gate when it was released, and it reaches the model as labelled background, like robot vision's look.

const MAX_REMAINDER_CHARS = 1200;
const MIN_REMAINDER_CHARS = 20;
const EXPIRES_MS = 10 * 60_000;
/** How many turns in a row may read the unheard part before it is done with. */
const TURNS_CARRIED = 2;

interface Interrupted {
  personId: string;
  remainder: string;
  at: number;
  /** The turn that last read it, and how many turns have. */
  lastTurnId: string | null;
  turns: number;
}

const pending = new Map<string, Interrupted>();

// FEEL-2: a person who cuts the reply off twice in a row is saying "shorter". Counts only, memory only, per conversation.
/** Consecutive cut-in turns that make the next replies shorter. */
export const CUT_IN_STREAK = 2;
/** How many following spoken turns stay short once the streak is reached. */
export const SHORT_TURNS_AFTER_CUT_INS = 5;
interface CutIns { streak: number; cutThisTurn: boolean; shortLeft: number; lastTurnId: string | null; lastAnswer: boolean }
const cutIns = new Map<string, CutIns>();

/** Called once per turn as it is planned: true while this conversation's recent replies were cut off. Idempotent per turn id. */
export function shorterAfterCutIns(conversationId: string, turnId: string): boolean {
  let entry = cutIns.get(conversationId);
  if (!entry) { entry = { streak: 0, cutThisTurn: false, shortLeft: 0, lastTurnId: null, lastAnswer: false }; setBounded(cutIns, conversationId, entry, 500); }
  if (entry.lastTurnId === turnId) return entry.lastAnswer;
  // The turn before this one was cut in on, or it was heard out and the run is over.
  entry.streak = entry.cutThisTurn ? entry.streak + 1 : 0;
  entry.cutThisTurn = false;
  if (entry.streak >= CUT_IN_STREAK) entry.shortLeft = SHORT_TURNS_AFTER_CUT_INS;
  const answer = entry.shortLeft > 0;
  if (answer) entry.shortLeft -= 1;
  entry.lastTurnId = turnId;
  entry.lastAnswer = answer;
  return answer;
}

/** Remember the unheard part of a released reply for the next turn of this conversation. A tiny remainder is not worth carrying. */
export function noteInterruptedReply(conversationId: string, personId: string, released: string, heardPrefix: string, now = Date.now()): void {
  const cut = cutIns.get(conversationId);
  if (cut) cut.cutThisTurn = true;
  else setBounded(cutIns, conversationId, { streak: 0, cutThisTurn: true, shortLeft: 0, lastTurnId: null, lastAnswer: false }, 500);
  const remainder = released.slice(heardPrefix.length).trim();
  if (remainder.length < MIN_REMAINDER_CHARS) {
    pending.delete(conversationId);
    return;
  }
  pending.set(conversationId, { personId, remainder: remainder.slice(0, MAX_REMAINDER_CHARS), at: now, lastTurnId: null, turns: 0 });
}

/** The unheard part of the last interrupted reply. Every turn of this person may read it, twice over, until the next reply is heard out. */
export function takeInterruptedReply(conversationId: string, personId: string, turnId: string, now = Date.now()): string | null {
  const entry = pending.get(conversationId);
  if (!entry) return null;
  if (entry.personId !== personId || now - entry.at > EXPIRES_MS) {
    pending.delete(conversationId);
    return null;
  }
  // One turn reads it as often as it likes; the turn after that is the last one, and past it the moment has gone.
  if (entry.lastTurnId !== null && entry.lastTurnId !== turnId) {
    entry.turns += 1;
    entry.lastTurnId = turnId;
    if (entry.turns >= TURNS_CARRIED) {
      pending.delete(conversationId);
      return null;
    }
  } else if (entry.lastTurnId === null) entry.lastTurnId = turnId;
  return entry.remainder;
}

/** Clear the carry only after the next spoken reply was reported heard to its end. */
export function heardInterruptedReply(conversationId: string): void { pending.delete(conversationId); }

/** Whether a turn may carry the unheard part at all. Spoken turns only: it brings length guidance ("one short sentence"), which a written
 * turn must never get (rule 5). Never on a crisis, safety or repair turn: a person who has just said something hard must not be offered
 * the rest of a story (rule 0; the same turns the spoken cue is suppressed on). */
export function mayCarryInterruptedReply(turn: { spokenSurface: boolean; crisis: boolean; crisisSignal: boolean; repair: string }): boolean {
  return turn.spokenSurface && !turn.crisis && !turn.crisisSignal && turn.repair === "none";
}

/** A turn that may not carry it ends it: the moment has passed. */
export function dropInterruptedReply(conversationId: string): void {
  pending.delete(conversationId);
}

export function __clearInterruptedRepliesForTests(): void {
  pending.clear();
  cutIns.clear();
}
