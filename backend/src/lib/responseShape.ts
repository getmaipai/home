// DETAIL-02 / DETAIL-04 (PLAN-01 for replies): before the model writes, code picks the size and shape of the answer: the move, a word
// target that follows the asker, how many camera details it may name, at most one fact, and whether a happy reaction is called for.
// The model writes the words (rule 1: code plans, the model writes; the model keeps look_now with detail full as its way to more).
// A seeded weighted draw, no model call, 1 ms. Spoken robot turns only: adult written chat is untouched (rule 5).
import type { AnswerScope } from "@/lib/answerScope";

export type Move = "bare" | "plus_detail" | "plus_question" | "callback" | "unsure";

export interface ShapeInput {
  scope: AnswerScope;
  /** Words the person said (a count, never a reading). */
  askerWords: number;
  act: string;
  /** The speaker is sad, afraid or angry, or the emotion is strong: no reaction opener, shorter. */
  heavy: boolean;
  /** The speaker's own words carry a marked feeling, so a reaction is called for. */
  marked: boolean;
  engagement: "brief" | "balanced" | "curious";
  /** The robot's camera is on for this turn: only then do the scope, the move and the detail budget mean anything. */
  camera: boolean;
  /** The one fact code picked from the scene digest, or null. */
  fact: { id: string; phrase: string } | null;
  /** An earlier thing the person said that a callback could tie to. */
  hasThread: boolean;
  /** Seconds since the look, or null with no picture. A look over 15 seconds old, or a guess, is hedged. */
  lookAgeS: number | null;
  /** Seeded draw in [0, 1): the same turn always draws the same move. */
  roll: number;
  /** Earlier shapes for this person and companion, newest first. */
  history: readonly ShapeRecord[];
  topic: string;
}

export interface ShapeRecord { topic: string; move: Move | null; reaction: boolean }

/** What the assembler registers for a spoken turn: the shape (robot camera turns) and the ring's avoid-list (every spoken turn). */
export interface TurnShape { shape: ResponseShape; avoid: string | null }

export interface ResponseShape {
  move: Move | null;
  /** Words the reply should stay under, or null for the plan's own ceiling. */
  lengthTarget: number | null;
  /** How many camera details the reply may name: 0 or 1 for a yes-or-no, null when open. */
  detailBudget: number | null;
  /** True when a quick happy reaction before the answer is called for. */
  reaction: boolean;
  fact: { id: string; phrase: string } | null;
  /** The instruction sentences for the volatile tail. At most about 30 tokens. */
  line: string;
}

export const OLD_LOOK_S = 15;
const CONFIRM_WEIGHTS: Record<Exclude<Move, "unsure">, number> = { bare: 45, plus_detail: 30, plus_question: 15, callback: 10 };
const MAX_DETAIL_IN_FIVE = 2;
/** At most one turn in three opens with a reaction. */
export const REACTION_WINDOW = 2;

/** Up to 4 words in gives up to 8 out, up to 12 in gives up to 18; longer keeps the plan's own ceiling. */
export function lengthTargetFor(askerWords: number): number | null {
  if (askerWords <= 0) return null;
  if (askerWords <= 4) return 8;
  if (askerWords <= 12) return 18;
  return null;
}

/** Acts whose answer is as long as the question: a yes, a thanks, a hello. A request or a story keeps its room. */
const SHORT_ACTS = new Set(["question", "greeting", "closing", "backchannel"]);

export function detailBudgetFor(scope: AnswerScope): number | null {
  return scope === "confirm" ? 1 : scope === "spot" || scope === "opinion" ? 1 : scope === "gist" ? 2 : null;
}

function reactionFor(input: ShapeInput): boolean {
  if (input.heavy) return false;
  if (input.act === "greeting" || input.marked) return true;
  const recent = input.history.slice(0, REACTION_WINDOW);
  if (recent.some((r) => r.reaction)) return false;
  return input.roll < 1 / 3;
}

function drawMove(input: ShapeInput): Move {
  if (input.lookAgeS === null || input.lookAgeS > OLD_LOOK_S) return "unsure";
  const sameTopic = input.history.filter((r) => r.topic === input.topic);
  const last = sameTopic[0]?.move ?? null;
  const detailLately = input.history.slice(0, 5).filter((r) => r.topic === input.topic && r.move === "plus_detail").length;
  const weights = { ...CONFIRM_WEIGHTS };
  if (input.engagement === "brief") { weights.bare *= 1.5; weights.plus_question = 0; }
  if (input.engagement === "curious") { weights.plus_question *= 1.5; weights.callback *= 1.5; }
  // A move with nothing to feed it leaves the draw; so does a move used last time, and a third detail in five.
  if (!input.fact || detailLately >= MAX_DETAIL_IN_FIVE) weights.plus_detail = 0;
  if (!input.hasThread) weights.callback = 0;
  if (last) weights[last as keyof typeof weights] = 0;
  const entries = Object.entries(weights).filter(([, w]) => w > 0) as [Move, number][];
  if (!entries.length) return "bare";
  const total = entries.reduce((n, [, w]) => n + w, 0);
  let at = input.roll * total;
  for (const [move, weight] of entries) { if (at < weight) return move; at -= weight; }
  return entries[entries.length - 1]![0];
}

const MOVE_LINE: Record<Move, (fact: string | null) => string> = {
  bare: () => "Answer yes in a few words and stop.",
  plus_detail: (fact) => `Answer yes, then mention ${fact}, once, lightly.`,
  plus_question: () => "Answer yes, then ask one short question back.",
  callback: () => "Answer yes, then tie it to something they told you earlier, only if it truly fits.",
  unsure: () => "Your look is old or unsure: say so in a few words, or call look_now first.",
};

export function shapeFor(input: ShapeInput): ResponseShape {
  const lengthTarget = SHORT_ACTS.has(input.act) && !input.heavy ? lengthTargetFor(input.askerWords) : null;
  const detailBudget = input.camera ? detailBudgetFor(input.scope) : null;
  const reaction = reactionFor(input);
  const move = input.camera && input.scope === "confirm" ? drawMove(input) : null;
  const fact = move === "plus_detail" ? input.fact : null;
  const sentences: string[] = [];
  if (move) sentences.push(MOVE_LINE[move](fact?.phrase ?? null));
  else if (detailBudget !== null) sentences.push(detailBudget === 1 ? "Name at most one thing from the camera." : `Name at most ${detailBudget} things from the camera.`);
  if (lengthTarget !== null) sentences.push(`Keep it under ${lengthTarget} words.`);
  return { move, lengthTarget, detailBudget, reaction, fact, line: sentences.join(" ") };
}

// Process memory only, like the scene. Keyed by person and companion so a second robot does not restart the count.
const shapes = new Map<string, ShapeRecord[]>();
export function shapeHistory(personId: string, companionId: string | null): ShapeRecord[] { return shapes.get(`${personId}|${companionId ?? ""}`) ?? []; }
export function recordShape(personId: string, companionId: string | null, topic: string, shape: ResponseShape): void {
  const key = `${personId}|${companionId ?? ""}`;
  shapes.set(key, [{ topic, move: shape.move, reaction: shape.reaction }, ...(shapes.get(key) ?? [])].slice(0, 10));
}
export function __resetShapesForTests(): void { shapes.clear(); }

/** Deterministic roll in [0, 1) from a turn id, so a replay draws the same move. */
export function rollFor(seed: string | undefined): number {
  seed = seed ?? "";
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 10_000) / 10_000;
}
