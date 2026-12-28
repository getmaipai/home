// CODE-08: every command sent to Code carries an id (X-Command-Id), and a resend of one that got no answer carries the same id, so Home never runs it twice.
const unanswered = new Map<string, string>();

export interface CommandTicket { headers: Record<string, string>; lost(): void }

/** Null for a read or any other address. */
export function commandTicket(path: string, init?: RequestInit): CommandTicket | null {
  const method = (init?.method ?? "GET").toUpperCase();
  if (!path.startsWith("/api/code/") || method === "GET" || method === "HEAD") return null;
  const body = init?.body;
  // A file upload is matched by the file object itself; other commands by their text.
  const file = body instanceof FormData ? body.get("file") : null;
  const content = file instanceof File ? `${file.name}:${file.size}:${file.lastModified}` : typeof body === "string" ? body : "";
  const key = `${method} ${path}\n${content}`;
  const id = unanswered.get(key) ?? `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  unanswered.delete(key);
  return { headers: { "x-command-id": id }, lost: () => { unanswered.set(key, id); } };
}
