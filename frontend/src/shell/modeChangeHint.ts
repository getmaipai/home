import { useSyncExternalStore } from "react";

/** S11: a mode picked while a turn runs applies from the next step. One small store so the mode menu and the footer line agree. */
let heldFor: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

export function noteModeChange(sessionId: string, running: boolean): void {
  const next = running ? sessionId : null;
  if (next !== heldFor) { heldFor = next; emit(); }
}
export function clearModeChange(): void { noteModeChange("", false); }
/** True while the turn that was running at the change is still running in this session. */
export function useModeChangeHint(sessionId: string | null, running: boolean): boolean {
  const held = useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => heldFor, () => null);
  return Boolean(sessionId) && held === sessionId && running;
}
