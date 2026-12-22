import { useSyncExternalStore } from "react";

export interface ChatCompanionChoice { id: string; name: string; tagline?: string; portrait?: string | null }
export interface ChatCompanionSwitch { choices: ChatCompanionChoice[]; activeId: string | null; onChange: (id: string | null) => Promise<void>; notice: string; temporary: boolean }

let state: ChatCompanionSwitch | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function setChatCompanionSwitch(next: ChatCompanionSwitch | null): void {
  const choicesEqual = (a: ChatCompanionChoice[], b: ChatCompanionChoice[]) => a.length === b.length && a.every((choice, index) => {
    const other = b[index];
    return other !== undefined && choice.id === other.id && choice.name === other.name && choice.tagline === other.tagline && choice.portrait === other.portrait;
  });
  if (state === null && next === null) return;
  if (state && next && state.activeId === next.activeId && state.notice === next.notice && state.temporary === next.temporary && state.onChange === next.onChange && choicesEqual(state.choices, next.choices)) return;
  state = next;
  listeners.forEach((listener) => listener());
}

export function useChatCompanionSwitch(): ChatCompanionSwitch | null {
  return useSyncExternalStore(subscribe, () => state, () => state);
}
