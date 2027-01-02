// UI-SPEED-01: answers are reused for a short while between screens (`queryClient.ts`), so a change the person just made must not hide
// behind an older answer. Every successful write through `request` rings this bell, and the query client then treats what it holds as
// old: the next screen that opens asks Home again, exactly as it did before answers were reused.

type Listener = (path: string) => void;
const listeners = new Set<Listener>();

/** Writes that say nothing about what a screen shows (a heartbeat, a "seen" beacon): they never make held answers old. */
const QUIET_WRITES = [/^\/api\/notifications\/closed-push\/presence/, /^\/api\/presence/, /^\/api\/telemetry/, /^\/api\/client-log/];

export function noteWrite(path: string, method: string | undefined): void {
  const verb = (method ?? "GET").toUpperCase();
  if (verb === "GET" || verb === "HEAD") return;
  if (QUIET_WRITES.some((quiet) => quiet.test(path))) return;
  for (const listener of listeners) listener(path);
}

export function onWrite(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
