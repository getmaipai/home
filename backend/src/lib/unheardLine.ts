// FEEL-1 (feel-real plan): a voice turn that heard sound but got no words says one short line, then stays quiet.
// The socket in routes/stt.ts asks here, so web voice, phone and robot sockets share one rule (RULES 1: code picks the moment, the pool holds the words).
import { pickVariant } from "@/lib/replyVariation";
import { mediaPlaying } from "@/lib/sceneAutoStates";
import { quietHours } from "@/lib/notifications";
import type { PersonRow } from "@/types";

/** One unheard line per listener per this long: a second mumble inside the window gets silence, not a second apology. */
/** FEEL-1: sound reached a voice turn but no words came out of it. Short, spoken once, then quiet. */
export const UNHEARD = [
  "Sorry, I didn't catch that. Say it again?",
  "I missed that one. Could you say it again?",
  "Hm, I didn't quite hear you. One more time?",
];

export const UNHEARD_GAP_MS = 20_000;
const lastSpokenAt = new Map<string, number>();

export function __resetUnheardForTests(): void { lastSpokenAt.clear(); }

/** The line to speak for a heard-sound, no-words turn, or null when this listener should hear nothing (spoke one lately, media is playing, quiet hours). */
export function unheardLineFor(person: PersonRow, deviceId: string | null, now = Date.now()): string | null {
  const key = deviceId ?? person.id;
  const last = lastSpokenAt.get(key);
  if (last !== undefined && now - last < UNHEARD_GAP_MS) return null;
  if (deviceId && mediaPlaying(deviceId, now)) return null;
  if (quietHours(person, new Date(now)).active) return null;
  if (lastSpokenAt.size > 500) lastSpokenAt.clear();
  lastSpokenAt.set(key, now);
  return pickVariant(person.id, "unheard", UNHEARD);
}
