// R13: Send now while the running round waits on an ask. The round is parked on the person's answer, so no tool step will ever end it. The ask is
// closed as declined (the person chose a different message over it) and the round stops now, so the promoted message starts at once and no ask is left open.
import { denyPendingFor } from "@/lib/codingBridge";

/** Closes every ask the session holds and stops the round through `stopNow`. Returns whether any ask was open. With none open the round stops at its next tool step as before. */
export function releaseAskForSendNow(sessionId: string, stopNow: () => void): boolean {
  const closed = denyPendingFor(sessionId);
  if (closed > 0) stopNow();
  return closed > 0;
}
