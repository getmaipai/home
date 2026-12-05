const listeners = new Map<string, Set<() => void>>();
export function onTurnCompleted(id: string, callback: () => void): () => void {
  const set = listeners.get(id) ?? new Set<() => void>(); set.add(callback); listeners.set(id, set);
  return () => { set.delete(callback); if (!set.size) listeners.delete(id); };
}
export function turnCompleted(id: string): void { const set = listeners.get(id); if (!set) return; listeners.delete(id); for (const callback of set) callback(); }
