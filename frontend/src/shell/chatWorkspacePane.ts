import { useSyncExternalStore } from "react";

export interface ChatWorkspaceTab { id: string; label: string; content: React.ReactNode }
export interface ChatWorkspaceState { sessionId: string | null; tabs: ChatWorkspaceTab[] }

let state: ChatWorkspaceState = { sessionId: null, tabs: [] };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const publish = (next: ChatWorkspaceState) => { if (next.sessionId === state.sessionId && next.tabs === state.tabs) return; state = next; listeners.forEach((listener) => listener()); };

export function setChatWorkspace(sessionId: string | null): void {
  if (sessionId === state.sessionId) return;
  publish({ sessionId, tabs: [] });
}

export function publishChatWorkspaceForAudience(ageBand: string, temporary: boolean, sessionId: string | null): void {
  setChatWorkspace(ageBand === "adult" && !temporary ? sessionId : null);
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
