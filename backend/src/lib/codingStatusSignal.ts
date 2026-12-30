// PREP-31: one call for every write that changes what a session's progress reads. A helper's change is also its parent's.
import { parentIdOf } from "@/lib/codingChildLinks";
import { notifyCodingStatus } from "@/lib/codingStream";

export function statusChanged(sessionId: string): void {
  notifyCodingStatus(sessionId);
  const parent = parentIdOf(sessionId);
  if (parent) notifyCodingStatus(parent);
}
