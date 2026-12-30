import type { PendingAsk } from "@/lib/conversationHistory";

/** APPROVE-CALM-01: the one rule for which parked ask waits on a person. A confirm card only, their own (an older one with
 * no actorId is the chat owner's), and not expired. Activity's list and the chat's work status both read it. */
export function waitingCard(stored: string | null, personId: string, now = Date.now()): PendingAsk | null {
  let pending: PendingAsk | null;
  try { pending = JSON.parse(stored ?? "null") as PendingAsk | null; } catch { return null; }
  if (pending?.kind !== "confirm") return null;
  if (pending.actorId && pending.actorId !== personId) return null;
  if (pending.expiresAt && Date.parse(pending.expiresAt) <= now) return null;
  return pending;
}
