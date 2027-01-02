// What every approval card of a Code session shares: how long it waits before it takes an answer, and sending one. When the reply to an answer is lost the hub
// is asked whether the request still waits, so the card never claims an answer that did not arrive and never loses one that did.
import { ApiError } from "@/lib/api";
import { codeApi } from "./codeApi";
import { hiddenAsk } from "./hiddenAsk";
import type { ApprovalChange } from "@maipai/ui/src/elements/approval-card";

/** A card takes no answer this long after it appears, so a click or a number key meant for something else does not answer it. */
export const APPROVAL_ARM_MS = 400;

const lost = (error: unknown): boolean => !(error instanceof ApiError) || error.status === 0 || error.status >= 500;

/** "sent" when the hub took the answer (even if its reply was lost), "lost" when the request still waits or the hub cannot be asked. Other refusals throw. */
export async function sendApproval(sessionId: string, requestId: string, answer: "allow" | "deny", scope: "once" | "session", instead?: string): Promise<"sent" | "lost"> {
  try {
    await (instead === undefined ? codeApi.answer(sessionId, requestId, answer, scope) : codeApi.answer(sessionId, requestId, answer, scope, instead));
    return "sent";
  } catch (error) {
    if (!lost(error)) throw error;
    try { return (await codeApi.view(sessionId)).requests.some((r) => r.request_id === requestId) ? "lost" : "sent"; }
    catch { return "lost"; }
  }
}

/** The kit ApprovalCard's answer props for a held request. `settled` reloads what the screen shows; a refusal from Home goes to `failed`.
 *  Spread it after the card's detail and change: an ask with hidden characters replaces them and gets no way to allow. */
export function approvalAnswer(sessionId: string, requestId: string, settled: () => unknown, failed: (error: unknown) => void, ask: { detail?: string | undefined; change?: ApprovalChange | undefined }) {
  const send = async (decision: "allow" | "deny", scope: "once" | "session", instead?: string): Promise<"sent" | "lost" | void> => {
    try { return await sendApproval(sessionId, requestId, decision, scope, instead); }
    catch (error) { failed(error); }
    finally { await settled(); }
  };
  const onInstead = (words: string) => send("deny", "once", words);
  const hidden = hiddenAsk(ask);
  if (hidden) return { armMs: APPROVAL_ARM_MS, ...hidden, onDeny: () => void send("deny", "once"), onInstead };
  return {
    armMs: APPROVAL_ARM_MS,
    markLookalikes: true,
    onDecide: (decision: "allow" | "deny", scope: "once" | "session") => send(decision, scope),
    onInstead,
  };
}
