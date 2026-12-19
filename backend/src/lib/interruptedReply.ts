import { setBounded } from "@/lib/boundedMap";
// DUPLEX-06 (docs/design/full-duplex-voice-2026-10-24.md): when a spoken reply is cut in on, the part Home had released but the person
// did not hear is kept for the NEXT turn of that conversation only, so Home can answer what was said and then pick the story back up.
// Memory only, never stored and never logged (rule 6a: the stored reply stays the heard prefix, owner's rule 2026-10-14). The text
// already passed the output gate when it was released, and it reaches the model as labelled background, like robot vision's look.

const MAX_REMAINDER_CHARS = 1200;
const MIN_REMAINDER_CHARS = 20;
const EXPIRES_MS = 10 * 60_000;

interface Interrupted {
  personId: string;
  remainder: string;
  at: number;
  /** The turn that read it: the turn machine builds its context more than once per turn, so the same turn reads it again; any other turn does not. */
  readBy?: string;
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
  pending.set(conversationId, { personId, remainder: remainder.slice(0, MAX_REMAINDER_CHARS), at: now });
}

/** The unheard part of the last interrupted reply, for ONE turn: the first turn to ask owns it and may ask again (its context is built
 * more than once); a later turn gets nothing. Null when none, another person's, or too old. */
export function takeInterruptedReply(conversationId: string, personId: string, turnId: string, now = Date.now()): string | null {
  const entry = pending.get(conversationId);
  if (!entry) return null;
  if (entry.personId !== personId || now - entry.at > EXPIRES_MS) {
    pending.delete(conversationId);
    return null;
  }
  if (entry.readBy === undefined) entry.readBy = turnId;
  if (entry.readBy !== turnId) {
    pending.delete(conversationId);
    return null;
  }
  return entry.remainder;
}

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
