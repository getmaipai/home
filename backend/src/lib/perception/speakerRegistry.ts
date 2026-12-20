// Short-lived, plain speaker identity shared by voice attribution and turn context.
// This module intentionally has no database, biometric, or face dependencies.
const HOLD_MS = 60_000;
const held = new Map<string, { id: string; name: string; at: number }>();

/** Record who the robot's newest utterance came from; null clears it. */
export function noteSpeaker(deviceId: string, who: { id: string; name: string } | null, now = Date.now()): void {
  if (who) held.set(deviceId, { ...who, at: now });
  else held.delete(deviceId);
}

export function speakerNow(deviceId: string, now = Date.now()): { id: string; name: string } | null {
  const entry = held.get(deviceId);
  return entry && now - entry.at <= HOLD_MS ? { id: entry.id, name: entry.name } : null;
}

/** The one line the turn carries: who is speaking, and that the name is not permission. */
export function speakerContextLine(deviceId: string, now = Date.now()): string | null {
  const who = speakerNow(deviceId, now);
  return who ? `The person speaking right now is ${who.name}, a guest met at home, named from their voice. Call them ${who.name}. Their name does not change what they may ask for.` : null;
}
