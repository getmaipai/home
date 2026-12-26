import { useSyncExternalStore } from "react";

// The workspace pane's open state is the shell's (Routes.tsx); the chat header draws the "Show workspace" control in its own action row,
// so it reads the state here and asks the shell to open the pane by event. One place for both, no second pane state.
let open = false;
const listeners = new Set<() => void>();
export const OPEN_WORKSPACE_PANE_EVENT = "maipai:open-workspace-pane";

export function setWorkspacePaneOpen(next: boolean): void {
  if (open === next) return;
  open = next;
  listeners.forEach((listener) => listener());
}
export function isWorkspacePaneOpen(): boolean { return open; }
export function useWorkspacePaneOpen(): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => open, () => false);
}
export function requestOpenWorkspacePane(): void { window.dispatchEvent(new Event(OPEN_WORKSPACE_PANE_EVENT)); }

/** The phone meta row's files count asks for the pane on its Changes tab. One name, owned here. */
export const OPEN_WORKSPACE_CHANGES_EVENT = "maipai:open-workspace-changes";
export function requestOpenWorkspaceChanges(): void { window.dispatchEvent(new Event(OPEN_WORKSPACE_CHANGES_EVENT)); }

/** The phone meta row's "Allowed for this session" entry asks the coding session view to open its allowances sheet (the one PermissionSheet). */
export const OPEN_SESSION_ALLOWANCES_EVENT = "maipai:open-session-allowances";
export function requestOpenSessionAllowances(): void { window.dispatchEvent(new Event(OPEN_SESSION_ALLOWANCES_EVENT)); }
