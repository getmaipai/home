import { useSyncExternalStore } from "react";

/** The skill picked for the next message only, from the "+" menu or a slash command. The hub checks the person may use it. */
export type SkillPick = { id: string; name: string };
let pick: SkillPick | null = null;
const listeners = new Set<() => void>();
export function setSkillPick(next: SkillPick | null): void { pick = next; for (const listener of listeners) listener(); }
export function consumeSkillPick(): string | undefined {
  const id = pick?.id;
  if (pick) setSkillPick(null);
  return id;
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useSkillPick(): SkillPick | null { return useSyncExternalStore(subscribe, () => pick); }
