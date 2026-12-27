// The one dictation problem to show. The adapter has no screen of its own, so it leaves the sentence here and the composer draws it.
let line = "";
const listeners = new Set<() => void>();

export function setDictationProblem(next: string): void {
  if (next === line) return;
  line = next;
  for (const listener of listeners) listener();
}

export const getDictationProblem = (): string => line;

export function subscribeDictationProblem(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
