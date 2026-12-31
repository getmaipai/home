// Two robots in one home can hear the same sentence. The first one whose gates pass it takes it; the other stays quiet.

/** How long a line stays taken: longer than two robots' speech-to-text finishing apart, shorter than a person saying it again. */
const CLAIM_MS = 4_000;
const claims = new Map<string, { deviceId: string; at: number }>();

/** True when this robot may answer the line: nobody else has taken the same words in the last few seconds. */
export function claimRobotLine(deviceId: string, text: string, now = Date.now()): boolean {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, "").replace(/\s+/gu, " ").trim();
  if (!words) return true;
  for (const [key, claim] of claims) if (now - claim.at >= CLAIM_MS) claims.delete(key);
  const held = claims.get(words);
  if (held && held.deviceId !== deviceId) return false;
  claims.set(words, { deviceId, at: now });
  return true;
}
