// UI-SPEED-02 (audit 2027-01-02): a few reads probe the Stack, app health or every project's git state live on each call and take
// seconds (`/api/engines` 1.5 to 2.3 s, `/api/code/projects` 1.7 s, `/api/status/apps` 2.5 s), and every open tab and every screen
// asks for them. This is one short in-process answer per key: callers inside the window share it, callers at the same moment share
// one read, and a failure is never kept. Any change through the API (`sharedReadsClearOnWrite` in app.ts) clears it, so a change the
// person makes is never hidden behind an older answer.

interface Entry { at: number; value: unknown; has: boolean; pending?: Promise<unknown> }
const entries = new Map<string, Entry>();
/** Off under test so every test reads what it just wrote; a test of the cache itself turns it on. */
let enabled = process.env.NODE_ENV !== "test";

export function setSharedReadsEnabled(on: boolean): void { enabled = on; }
export function clearSharedReads(): void { entries.clear(); }

export interface SharedReadOptions {
  /** An answer older than the window but younger than this is returned at once while a new one is read behind it (for polled reads). */
  serveStaleMs?: number;
  now?: () => number;
}

export async function sharedRead<T>(key: string, ttlMs: number, load: () => Promise<T>, options: SharedReadOptions = {}): Promise<T> {
  if (!enabled) return load();
  const now = options.now ?? Date.now;
  const entry = entries.get(key) ?? { at: 0, value: undefined, has: false };
  entries.set(key, entry);
  const age = now() - entry.at;
  if (entry.has && age < ttlMs) return entry.value as T;
  const refresh = (): Promise<unknown> => {
    if (entry.pending) return entry.pending;
    const pending = load().then((value) => {
      // Cleared while this read was out (a write happened): the answer goes to its caller, and is not kept.
      if (entries.get(key) === entry) { entry.value = value; entry.has = true; entry.at = now(); }
      return value;
    }).finally(() => { if (entry.pending === pending) entry.pending = undefined; });
    entry.pending = pending;
    return pending;
  };
  if (entry.has && options.serveStaleMs !== undefined && age < options.serveStaleMs) {
    void refresh().catch(() => undefined);
    return entry.value as T;
  }
  return refresh() as Promise<T>;
}
