// PC-CHATCODE-01: the six data parts a turn that touched a coding session carries, in the order they read. Each holds only the session id
// (chatCodeCards.tsx draws them from the Code routes); the same function serves the live reply and a reload.
import type { ThreadAssistantMessagePart } from "@assistant-ui/react";

export const CODE_PART_NAMES = ["code-attached", "code-task", "code-plan", "code-question", "code-request", "code-changes", "code-actions", "code-helpers"] as const;

export function codeSessionParts(code: { session_id: string } | undefined): ThreadAssistantMessagePart[] {
  if (!code) return [];
  return CODE_PART_NAMES.map((name) => ({ type: "data", name, data: { session_id: code.session_id } }) as ThreadAssistantMessagePart);
}
