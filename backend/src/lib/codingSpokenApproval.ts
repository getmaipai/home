// Spoken approval and the spoken end-of-turn line of a coding session. The words come only from the hub's own speech-to-text stream
// (routes/stt.ts), never from typed text. One microphone session may answer one approval: the only card waiting when it opened.
import { answerHostRequest, askNeedsReading, isClickOnlyRequest, pendingRequestsFor } from "@/lib/codingBridge";
import { getCodingSession } from "@/lib/codingSessions";
import { matchApprovalPhrase, spokenTurnSummary } from "@/lib/codingSpoken";
import { turnFactsFor } from "@/lib/codingTurns";
import type { DeviceKind } from "@/lib/devices";
import type { PersonRow } from "@/types";

/** A robot, TV or pod is heard by whoever is in the room, so its microphone never approves. */
const PERSONAL: readonly DeviceKind[] = ["phone", "desktop", "browser"];

export interface SpokenApproval { hear(said: string): "allow" | "deny" | null }

const onlyCard = (person: PersonRow, sessionId: string, requestId: string): boolean => {
  const waiting = pendingRequestsFor(person.id, sessionId);
  return waiting.length === 1 && waiting[0]!.request_id === requestId;
};

/** Call when the microphone opens. Null when nothing may be approved by it. */
export function openSpokenApproval(person: PersonRow, sessionId: string, requestId: string, device: DeviceKind | null): SpokenApproval | null {
  if ((device && !PERSONAL.includes(device)) || !onlyCard(person, sessionId, requestId) || isClickOnlyRequest(requestId)) return null;
  let used = false;
  return {
    hear(said) {
      const answer = matchApprovalPhrase(said);
      if (!answer || used || !onlyCard(person, sessionId, requestId)) return null;
      if (answer === "allow" && askNeedsReading(requestId)) return null;
      try { answerHostRequest(person, sessionId, requestId, answer, "once"); } catch { return null; }
      used = true;
      return answer;
    },
  };
}

/** The checked line for the session's owner; null for anyone else. */
export async function spokenLineFor(person: PersonRow, sessionId: string): Promise<string | null> {
  if (!getCodingSession(person, sessionId)) return null;
  const facts = turnFactsFor(sessionId);
  return spokenTurnSummary({ ...facts, waitingForApproval: pendingRequestsFor(person.id, sessionId).length > 0 });
}
