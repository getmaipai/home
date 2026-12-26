import { useMemo } from "react";
import { chatPresence, type ChatPresence } from "@/apps/chat/chatPresence";

/** This chat's own coding session, from the list the chat page already loads. Never another chat's, never the companion's other work. */
export function findChatSession<T extends { id: string; state: string }>(sessions: readonly T[], codingSessionId: string | null | undefined): { state: string } | null {
  const found = codingSessionId ? sessions.find((session) => session.id === codingSessionId) : undefined;
  return found ? { state: found.state } : null;
}

/** The states of the helpers (sub-sessions) a session started, when the list carries a parent id. */
export function childStatesOf(sessions: readonly { id: string; state: string; parent_session_id?: string | null }[], codingSessionId: string | null | undefined): string[] {
  return codingSessionId ? sessions.filter((session) => session.parent_session_id === codingSessionId).map((session) => session.state) : [];
}

export function useCompanionHeader({ sessions, codingSessionId, thinking }: { sessions: readonly { id: string; state: string; parent_session_id?: string | null }[]; codingSessionId: string | null | undefined; thinking: boolean }): ChatPresence {
  const state = findChatSession(sessions, codingSessionId)?.state;
  const children = childStatesOf(sessions, codingSessionId).join(",");
  return useMemo(() => chatPresence({ session: state ? { state } : null, thinking, childStates: children ? children.split(",") : [] }), [state, thinking, children]);
}
