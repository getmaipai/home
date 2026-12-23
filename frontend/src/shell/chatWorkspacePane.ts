import { useSyncExternalStore } from "react";

export interface ChatWorkspaceTab { id: string; label: string; content: React.ReactNode }
export interface ChatWorkspaceState { sessionId: string | null; conversationId: string | null; tabs: ChatWorkspaceTab[] }

let state: ChatWorkspaceState = { sessionId: null, conversationId: null, tabs: [] };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const publish = (next: ChatWorkspaceState) => { if (next.sessionId === state.sessionId && next.conversationId === state.conversationId && next.tabs === state.tabs) return; state = next; listeners.forEach((listener) => listener()); };

/** The conversation id rides along so the composer can reach the conversation's own workspace queue routes (CODE-STEP6B). */
export function setChatWorkspace(sessionId: string | null, conversationId: string | null = null): void {
  const conversation = sessionId ? conversationId : null;
  if (sessionId === state.sessionId && conversation === state.conversationId) return;
  publish({ sessionId, conversationId: conversation, tabs: [] });
}

export function getChatWorkspace(): ChatWorkspaceState { return state; }

export function publishChatWorkspaceForAudience(ageBand: string, temporary: boolean, sessionId: string | null, conversationId: string | null = null): void {
  setChatWorkspace(ageBand === "adult" && !temporary ? sessionId : null, conversationId);
}

export function setChatWorkspaceTabs(sessionId: string, tabs: ChatWorkspaceTab[]): void {
  if (state.sessionId !== sessionId) return;
  publish({ ...state, tabs });
}

export function useChatWorkspace(): ChatWorkspaceState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export function mergeWorkspaceTabs<T extends { id: string }, U extends { id: string }>(existing: T[], workspaceTabs: U[]): Array<T | U> {
  return [...existing, ...workspaceTabs.filter((tab) => !existing.some((current) => current.id === tab.id))];
}
