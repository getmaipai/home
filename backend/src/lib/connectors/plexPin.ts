// INTEG-P4: the plex.tv half of a Plex sign-in. A PIN is started on plex.tv, the person opens the auth URL on any device and signs
// in there, and Home polls the same pin until it carries a token. The token lands in that person's own settings and never rides in
// a returned value or a log line; only its presence does.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { setValue } from "@/lib/settings";
import { PLEX_TOKEN_KEY } from "@/settings/householdServiceKeys";

const PLEX_TV = "https://plex.tv";
const CALL_TIMEOUT_MS = 10_000;

/** Test-only: the fetch every plex.tv call falls back to when a caller passes none. */
let pinFetch: typeof fetch | undefined;
export function __setPlexPinFetchForTests(next: typeof fetch | null): void { pinFetch = next ?? undefined; }

/** INTEG-P9: the fetch every plex.tv call uses when a caller passes none, so callers can share one fake in tests. */
export function plexFetch(): typeof fetch { return pinFetch ?? globalThis.fetch; }

export type PlexPinStart = { id: number; code: string; authUrl: string; /** Plain copy when plex.tv refused, alongside empty fields. */ error?: string };
export type PlexPinPoll = { status: "waiting" | "linked" | "error" };

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const recordOf = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** One call to plex.tv with a ten second cap. Any failure is null, so the caller decides what "error" means for its step. */
async function call(clientId: string, path: string, init: RequestInit = {}, fetcher: typeof fetch = globalThis.fetch): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
  try {
    const response = await fetcher(`${PLEX_TV}${path}`, {
      ...init,
      headers: { accept: "application/json", "content-type": "application/json", "X-Plex-Client-Identifier": clientId, ...(init.headers as Record<string, string> | undefined) },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    try { return recordOf(await response.json()); } catch { return null; }
  } catch { return null; } finally { clearTimeout(timer); }
}

const authUrlFor = (clientId: string, code: string): string => `https://app.plex.tv/auth#?clientID=${encodeURIComponent(clientId)}&code=${encodeURIComponent(code)}&context[device][product]=MaiPai%20Home`;

/** Starts a strong PIN: the person opens `authUrl`, signs in to plex.tv there, and nothing is stored yet. */
export async function startPlexPin(input: { fetch?: typeof fetch; clientId: string }): Promise<PlexPinStart> {
  const body = await call(input.clientId, "/api/v2/pins?strong=true", { method: "POST", body: JSON.stringify({ strong: true }) }, input.fetch ?? pinFetch ?? globalThis.fetch);
  if (body === null) return { id: 0, code: "", authUrl: "", error: "Plex did not answer. Check the connection and start the sign-in again." };
  const code = textOf(body.code);
  if (code === "") return { id: Number(body.id) || 0, code: "", authUrl: "", error: "Plex sent no sign-in code. Start the sign-in again." };
  return { id: Number(body.id) || 0, code, authUrl: authUrlFor(input.clientId, code) };
}

/** Writes the token into the person's own settings. The default store is what production uses; a caller may pass its own. */
export function storePlexToken(personId: string, token: string): void {
  const actor = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (!actor) return;
  setValue(actor, `person:${personId}`, PLEX_TOKEN_KEY, token);
}

/** Polls one pin. No token yet is `waiting`; a token is stored and reported as `linked` without the token itself. */
export async function pollPlexPin(input: { id: number; personId: string; fetch?: typeof fetch; clientId: string; store?: (personId: string, token: string) => void }): Promise<PlexPinPoll> {
  const body = await call(input.clientId, `/api/v2/pins/${input.id}`, {}, input.fetch ?? pinFetch ?? globalThis.fetch);
  if (body === null) return { status: "error" };
  const token = textOf(body.authToken);
  if (token === "") return { status: "waiting" };
  (input.store ?? storePlexToken)(input.personId, token);
  return { status: "linked" };
}