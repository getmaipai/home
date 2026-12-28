// CODE-08: every command sent to Code carries an id (X-Command-Id), and a resend of one that got no answer carries the same id, so Home never runs it twice.
const KEEP_UNANSWERED_MS = 3 * 60_000;
const unanswered = new Map<string, { id: string; since: number }>();

export interface CommandTicket { headers: Record<string, string>; lost(): void }

/** Null for a read or any other address. */
export function commandTicket(path: string, init?: RequestInit): CommandTicket | null {
  const method = (init?.method ?? "GET").toUpperCase();
  if (!path.startsWith("/api/code/") || method === "GET" || method === "HEAD") return null;
  const body = init?.body;
  // A file upload is matched by every field and file it carries; other commands by their text.
  const part = (value: FormDataEntryValue) => (value instanceof File ? `file:${value.name}:${value.size}:${value.lastModified}` : value);
  const content = body instanceof FormData ? JSON.stringify([...body.entries()].map(([name, value]) => [name, part(value)])) : typeof body === "string" ? body : "";
  const key = `${method} ${path}\n${content}`;
  const now = Date.now();
  for (const [k, held] of unanswered) if (now - held.since >= KEEP_UNANSWERED_MS) unanswered.delete(k);
  const held = unanswered.get(key);
  const id = held?.id ?? `cmd-${now.toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  unanswered.delete(key);
  return { headers: { "x-command-id": id }, lost: () => { unanswered.set(key, { id, since: held?.since ?? Date.now() }); } };
}
