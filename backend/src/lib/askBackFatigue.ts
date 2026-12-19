// FEEL-4 (feel-real plan): two follow-up questions in a row that the person moved past mean the companion stops asking for a while.
// Facts only: each earlier turn stores its frozen plan and the person's signal, so "asked" is the plan having allowed the question and the
// reply ending in one, and "ignored" is the person's next turn being a new request, a goodbye or a bare acknowledgment (a typed TurnSignal act).
// The register reads this as one boolean and forbids the ask_back move; the model never sees a sentence about it.
import { and, asc, desc, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns } from "@/db/schema";
import { turnPlanOf, turnSignalOf } from "@/lib/conversationHistory";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";

/** Ignored questions in a row that silence the next ones. */
export const IGNORED_ASKS_TO_STOP = 2;
/** How long the quiet lasts, counted from the last ignored question. */
export const ASK_BACK_QUIET_MS = 10 * 60_000;

const MOVED_ON: ReadonlySet<TurnSignal["primary_act"]> = new Set(["directive", "question", "closing", "backchannel"]);

/** The person's turn did not answer the question put to them: a new request, a goodbye or an acknowledgment that does not lean on the last turn. */
export function movedOn(signal: Pick<TurnSignal, "primary_act" | "refers_to_prior"> | null): boolean {
  return !!signal && MOVED_ON.has(signal.primary_act) && signal.refers_to_prior !== true;
}

/** The reply put a question to the person: the plan allowed the move, and the last sentence is a question. */
export function askedBack(plan: { moves: { ask_back: string } } | null, replyText: string): boolean {
  if (!plan || plan.moves.ask_back === "forbidden") return false;
  const text = replyText.trim();
  return text.endsWith("?");
}

/** Whether this conversation's last replies asked and were passed over, so the next reply must not ask. `current` is the signal of the turn being planned. */
export function askBackIgnored(conversationId: string, currentTurnId: string, current: Pick<TurnSignal, "primary_act" | "refers_to_prior">, now = Date.now()): boolean {
  const rows = db
    .select({ id: conversationTurns.id, signal: conversationTurns.signal, plan: conversationTurns.plan, replyText: conversationTurns.replyText, createdAt: conversationTurns.createdAt })
    .from(conversationTurns)
    .where(and(eq(conversationTurns.conversationId, conversationId), eq(conversationTurns.status, "done"), ne(conversationTurns.id, currentTurnId)))
    .orderBy(desc(conversationTurns.createdAt))
    .limit(8)
    .all()
    .reverse();
  let ignored = 0;
  let lastIgnoredAt = 0;
  // Walk back from the newest pair: reply k, then the person's next turn (the following row's signal, or the turn being planned).
  for (let k = rows.length - 1; k >= 0; k--) {
    const row = rows[k]!;
    if (!askedBack(turnPlanOf(row), row.replyText)) continue;
    const next = k === rows.length - 1 ? current : turnSignalOf(rows[k + 1]!);
    if (!movedOn(next)) break;
    ignored += 1;
    if (lastIgnoredAt === 0) lastIgnoredAt = Date.parse(k === rows.length - 1 ? new Date(now).toISOString() : rows[k + 1]!.createdAt);
    if (ignored >= IGNORED_ASKS_TO_STOP) break;
  }
  return ignored >= IGNORED_ASKS_TO_STOP && now - lastIgnoredAt <= ASK_BACK_QUIET_MS;
}

/** FEEL-4: a finished sentence that asks something. */
export function isQuestion(sentence: string): boolean {
  return /\?["')\]]*$/.test(sentence);
}
