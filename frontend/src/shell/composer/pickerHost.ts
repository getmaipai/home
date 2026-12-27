import { useSyncExternalStore } from "react";

// I5: the row under the composer (the workspace footer) registers itself here; the composer's picker is drawn into it, so the worker, model and effort have room in full.
let host: HTMLElement | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function setPickerHost(node: HTMLElement | null): void {
  if (host === node) return;
  host = node;
  listeners.forEach((listener) => listener());
}
export function usePickerHost(): HTMLElement | null { return useSyncExternalStore(subscribe, () => host, () => null); }
