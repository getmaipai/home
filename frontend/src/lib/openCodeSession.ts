// Phase 3 port P2: a link to a coding session opens the session's chat. Only the session id is known at most links, so this asks the hub which chat holds it
// (the same lookup the /apps/code redirect uses). When the hub cannot say, the old address is the fallback: the redirect still lands the person somewhere.
import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { codeApi } from "@/apps/code/codeApi";

export const chatAddressOf = (conversationId: string): string => `/chat?conversation=${encodeURIComponent(conversationId)}`;
export const oldCodeAddressOf = (sessionId: string): string => `/apps/code/${encodeURIComponent(sessionId)}`;

/** The chat address for a session, or its old Code address when no chat is found. */
export async function codeSessionAddress(sessionId: string): Promise<string> {
  try {
    const found = await codeApi.conversation(sessionId);
    return typeof found.conversation_id === "string" && found.conversation_id ? chatAddressOf(found.conversation_id) : oldCodeAddressOf(sessionId);
  } catch {
    return oldCodeAddressOf(sessionId);
  }
}

/** Returns a function that opens a session's chat. */
export function useOpenCodeSession(): (sessionId: string) => void {
  const navigate = useNavigate();
  return useCallback((sessionId: string) => { void codeSessionAddress(sessionId).then((to) => navigate(to)); }, [navigate]);
}
