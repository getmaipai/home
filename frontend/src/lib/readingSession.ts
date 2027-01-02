/** What belongs to a reading rather than to the bar that draws it, so it outlives leaving the chat: whether later replies are read too,
 * which reply is being read, where it was started, and how many chat players are up. */
export interface ReadingSession {
  keepReading: boolean;
  messageId: string | undefined;
  /** The address of the chat the reading belongs to. */
  path: string | undefined;
  /** Chat players on screen; with none, the shell draws the controls. */
  bars: number;
}

const INITIAL: ReadingSession = { keepReading: false, messageId: undefined, path: undefined, bars: 0 };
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
    if ((Object.keys(next) as (keyof ReadingSession)[]).every((key) => next[key] === state[key])) return;
    state = next;
    for (const listener of [...listeners]) listener();
  },
};

/** A chat player is up until the returned function is called. */
export function attachReadingBar(): () => void {
  readingSession.set({ bars: state.bars + 1 });
  return () => readingSession.set({ bars: Math.max(0, state.bars - 1) });
}

/** Test seam. */
export function resetReadingSession(): void {
  readingSession.set(INITIAL);
}
