/** What belongs to a reading rather than to the bar that draws it, so it outlives leaving the chat: whether later replies are read too,
 * and which reply is being read. */
export interface ReadingSession {
  keepReading: boolean;
  messageId: string | undefined;
}

const INITIAL: ReadingSession = { keepReading: false, messageId: undefined };
let state = INITIAL;
const listeners = new Set<() => void>();

export const readingSession = {
  getSnapshot: (): ReadingSession => state,
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  set(patch: Partial<ReadingSession>): void {
    const next = { ...state, ...patch };
    if (next.keepReading === state.keepReading && next.messageId === state.messageId) return;
    state = next;
    for (const listener of [...listeners]) listener();
  },
};

/** Test seam. */
export function resetReadingSession(): void {
  readingSession.set(INITIAL);
}
