import { useSyncExternalStore } from "react";
import { isAdultBand } from "@/lib/audience";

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
  setChatWorkspace(isAdultBand(ageBand) && !temporary ? sessionId : null, conversationId);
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

const LEAD_ORDER = ["code-changes", "code-files", "code-terminal", "code-progress", "code-preview"];

/** The right pane of a coding chat reads Changes, Files, Terminal, Progress, Preview; any other workspace tab follows in the order it came. */
export function orderWorkspaceTabs<T extends { id: string }>(tabs: T[]): T[] {
  const rank = (id: string) => { const at = LEAD_ORDER.indexOf(id); return at === -1 ? LEAD_ORDER.length : at; };
  return tabs.map((tab, index) => ({ tab, index })).sort((a, b) => rank(a.tab.id) - rank(b.tab.id) || a.index - b.index).map(({ tab }) => tab);
}

const CODING_PANE_KEY = "maipai.coding.pane";

/** The person's own choice for a coding chat's pane. Absent means open by default. */
export function recalledCodingPane(): "open" | "closed" | null {
  try { const value = window.localStorage.getItem(CODING_PANE_KEY); return value === "open" || value === "closed" ? value : null; } catch { return null; }
}

export function rememberCodingPane(open: boolean): void {
  try { window.localStorage.setItem(CODING_PANE_KEY, open ? "open" : "closed"); } catch { /* local storage may be unavailable */ }
}

/** S15: the session whose own thread (with its approval and question cards) is drawn on this page. The cards under the composer step aside for it, so exactly one card answers a request. */
let embeddedThread: string | null = null;
const embeddedListeners = new Set<() => void>();
export function setEmbeddedThread(sessionId: string | null): void { if (embeddedThread === sessionId) return; embeddedThread = sessionId; embeddedListeners.forEach((fn) => fn()); }
export function useEmbeddedThread(): string | null {
  return useSyncExternalStore((fn) => { embeddedListeners.add(fn); return () => { embeddedListeners.delete(fn); }; }, () => embeddedThread, () => null);
}
