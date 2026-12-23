import type { PersonRow } from "@/types";
import { isAdultBand } from "@/lib/audience";
import { advance, startGuided, type GuidedState } from "@/lib/guidedSession";
import { canReadNotes } from "./access";

// The open draft is in memory only: a hub restart loses it, and "save it" with no open session is an ordinary turn the model answers.
// A capture session: a brain dump over several turns. The draft lives here, in memory like an impression, until "save it"
// writes one dated checklist through notes_capture. Turns are counted by the shared guidedSession step counter.
export const CAPTURE_MAX_ITEMS = 100;
export const CAPTURE_MAX_TURNS = 50;
export const CAPTURE_IDLE_MS = 24 * 60 * 60 * 1000;
const ITEM_MAX = 200;
const MAX_SESSIONS = 500;

export interface CaptureSession { personId: string; items: string[]; guided: GuidedState; touched: number }
const sessions = new Map<string, CaptureSession>();

const OPEN_RE = /\b(?:brain[\s-]?dump|(?:let\s+me|i\s+want\s+to|i\s+need\s+to|help\s+me)\s+dump\s+(?:my|all|some)\b[^.?!]{0,30}(?:to-?dos?|tasks?|thoughts|list|ideas))/i;
const SAVE_RE = /^\W*(?:save(?:\s+it|\s+that|\s+this)?|that(?:'|’)?s\s+all|that\s+is\s+all|i(?:'|’)?m\s+done|done)\W*$/i;
const CANCEL_RE = /^\W*(?:cancel|never\s*mind|forget\s+it|discard(?:\s+it)?)\W*$/i;

export type CaptureDecision = { kind: "open" | "add" | "save" | "cancel" | "expired" };

/** Ends a person's open session without saving (a turn the safety floor did not pass, or a person no longer allowed notes). */
export function cancelCaptureSession(conversationId: string, personId: string): void { if (sessions.get(conversationId)?.personId === personId) sessions.delete(conversationId); }
export function __resetCaptureSessionsForTests(): void { sessions.clear(); }
export function captureSessionOf(conversationId: string): CaptureSession | undefined { return sessions.get(conversationId); }

export function parseCaptureItems(text: string): string[] {
  return text.split(/[\r\n;]+/).flatMap((line) => (line.includes(",") && line.length > 0 ? line.split(",") : [line]))
    .map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim().slice(0, ITEM_MAX)).filter(Boolean);
}

/** Sync decision, so the turn can skip the model before it starts. Null means an ordinary turn. */
export function decideCapture(input: { conversationId: string; actor: PersonRow; band: string; text: string; now?: number }): CaptureDecision | null {
  if (!isAdultBand(input.band as never) || !canReadNotes({ id: input.actor.id, role: input.actor.role })) { cancelCaptureSession(input.conversationId, input.actor.id); return null; }
  const now = input.now ?? Date.now();
  const held = sessions.get(input.conversationId);
  if (held && held.personId === input.actor.id) {
    const command = CANCEL_RE.test(input.text) ? "cancel" : SAVE_RE.test(input.text) ? "save" : null;
    if (now - held.touched > CAPTURE_IDLE_MS) return command || OPEN_RE.test(input.text) ? { kind: "expired" } : (sessions.delete(input.conversationId), null);
    return { kind: command ?? "add" };
  }
  return !held && OPEN_RE.test(input.text) ? { kind: "open" } : null;
}

export async function runCapture(input: {
  decision: CaptureDecision; conversationId: string; actor: PersonRow; text: string; turnId?: string; now?: number;
  save: (args: { items: string[]; topic?: string }) => Promise<{ ok: boolean; text: string }>;
}): Promise<string> {
  const now = input.now ?? Date.now(); const held = sessions.get(input.conversationId);
  switch (input.decision.kind) {
    case "open": {
      if (sessions.size >= MAX_SESSIONS) { const oldest = [...sessions.entries()].sort((a, b) => a[1].touched - b[1].touched)[0]; if (oldest) sessions.delete(oldest[0]); }
      sessions.set(input.conversationId, { personId: input.actor.id, items: [], guided: startGuided(CAPTURE_MAX_TURNS), touched: now });
      return "Brain dump started. Tell me your items, a few per message if you like. Say \"save it\" when you are done, or \"cancel\" to drop it.";
    }
    case "expired": {
      sessions.delete(input.conversationId);
      return "That brain dump ended after sitting idle or reaching its limit, and nothing was saved. Say \"brain dump\" to start a new one.";
    }
    case "cancel": { sessions.delete(input.conversationId); return "Okay, brain dump cancelled. Nothing was saved."; }
    case "save": {
      if (!held) return "There is no brain dump open. Say \"brain dump\" to start one.";
      if (!held.items.length) return "Nothing to save yet. Tell me some items first, or say \"cancel\".";
      const result = await input.save({ items: held.items });
      if (!result.ok) return `${result.text} Your ${held.items.length} items are still here; say "save it" to try again.`;
      sessions.delete(input.conversationId);
      return `${result.text.split("\n")[0]} (${held.items.length} ${held.items.length === 1 ? "item" : "items"}).`;
    }
    case "add": {
      if (!held) return "There is no brain dump open. Say \"brain dump\" to start one.";
      if (held.guided.done) return `This brain dump reached its ${CAPTURE_MAX_TURNS} message limit with ${held.items.length} items. Say "save it" to keep them or "cancel" to drop them.`;
      const room = CAPTURE_MAX_ITEMS - held.items.length; const parsed = parseCaptureItems(input.text);
      held.items.push(...parsed.slice(0, room)); held.guided = advance(held.guided); held.touched = now;
      const n = held.items.length; const dropped = parsed.length - Math.min(parsed.length, room);
      return `${n} ${n === 1 ? "item" : "items"} so far.${dropped > 0 ? ` That is the limit of ${CAPTURE_MAX_ITEMS}, so ${dropped} did not fit; say "save it" now.` : ""}`;
    }
  }
}
