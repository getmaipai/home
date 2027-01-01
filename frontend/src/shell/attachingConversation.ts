import { useSyncExternalStore } from "react";

/** The chat that is getting a new agent session right now. The chat page keeps its thread on screen, with the sent
 * message, until the session has something to draw; swapping earlier shows a blank frame. */
let current: string | null = null;
const listeners = new Set<() => void>();

export function setAttachingConversation(conversationId: string | null): void {
  current = conversationId;
  for (const listener of listeners) listener();
}
export const attachingConversation = (): string | null => current;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useAttachingConversation = (): string | null => useSyncExternalStore(subscribe, attachingConversation);
