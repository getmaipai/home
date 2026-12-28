/** CONTACTS-RESOLVE-01: the CardDAV adapter behind the ContactsSession seam.
 * Built like openCaldavSession: Basic auth for app passwords, a Custom bearer
 * auth function through the token source for OAuth, lazy login once. Only this
 * file and caldav.ts import tsdav. Errors crossing the seam are ContactsError
 * whose message is only the kind string: never server text, never the secret. */

import { DAVClient } from "tsdav";

import {
  CONTACTS_FIND_MAX,
  type ContactBirthday,
  ContactRow,
  ContactsError,
  ContactsFailureKind,
  ContactsSession,
  matchesName,
} from "./contactsSession";
import type { DavContactsWriteLike } from "./contactsSnapshot";
import type { TokenSource } from "./mailSession";

export interface CarddavPreset {
  serverUrl: string;
}

export const ICLOUD_CARDDAV_PRESET: CarddavPreset = { serverUrl: "https://contacts.icloud.com" };
export const FASTMAIL_CARDDAV_PRESET: CarddavPreset = { serverUrl: "https://carddav.fastmail.com/dav/" };
export const GOOGLE_CARDDAV_PRESET: CarddavPreset = { serverUrl: "https://www.googleapis.com/.well-known/carddav" };

/** The known CardDAV endpoints; "other" has no preset and needs a typed server URL. */
export function carddavPresetFor(kind: "icloud" | "fastmail" | "google" | "other"): CarddavPreset | null {
  if (kind === "icloud") return ICLOUD_CARDDAV_PRESET;
  if (kind === "fastmail") return FASTMAIL_CARDDAV_PRESET;
  if (kind === "google") return GOOGLE_CARDDAV_PRESET;
  return null;
}

/** Minimal tsdav address book surface the adapter uses, so tests can inject a fake. */
export interface DavContactsClientLike {
  login(): Promise<void>;
  fetchAddressBooks(): Promise<{ url: string }[]>;
  fetchVCards(p: { addressBook: { url: string } }): Promise<{ url: string; data?: unknown }[]>;
}

/** A card reduced to the fields home shows; nothing else is ever returned. */
export interface ParsedVCard {
  name: string;
  emails: string[];
  org?: string;
  birthday?: string;
}

/** Split raw vCard text into unfolded property lines (RFC 6350 folding: a line
 * starting with a space or tab continues the previous one). */
function unfoldLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (/^[ \t]/.test(raw)) {
      const prev = out[out.length - 1];
      if (prev !== undefined) out[out.length - 1] = prev + raw.slice(1);
      continue;
    }
    out.push(raw);
  }
  return out.filter((line) => line.trim() !== "");
}

interface Property {
  name: string;
  value: string;
}

/** Read NAME;PARAM=x:value. Params are dropped; only the first colon splits. */
function parseLine(line: string): Property | null {
  const colon = line.indexOf(":");
  if (colon <= 0) return null;
  const [rawName = ""] = line.slice(0, colon).split(";");
  const name = rawName.trim().toUpperCase();
  if (!name) return null;
  return { name, value: line.slice(colon + 1).trim() };
}

/** N:Doe;John;;; becomes "John Doe"; empty parts are skipped. */
function nameFromN(value: string): string {
  const parts = value.split(";");
  const family = (parts[0] ?? "").trim();
  const given = (parts[1] ?? "").trim();
  return [given, family].filter(Boolean).join(" ");
}

/** Plain vCard reader: FN (falling back to N), every EMAIL value, ORG's first part.
 * NOTE, URL, X- and every other property are ignored. Null when there is no name, or neither an email nor a birthday. */
export function parseVCard(text: string): ParsedVCard | null {
  let fn = "";
  let n = "";
  let org = "";
  let birthday = "";
  const emails: string[] = [];
  for (const line of unfoldLines(text)) {
    const prop = parseLine(line);
    if (!prop) continue;
    if (prop.name === "FN") {
      if (!fn) fn = prop.value;
    } else if (prop.name === "N") {
      if (!n) n = prop.value;
    } else if (prop.name === "EMAIL") {
      if (prop.value) emails.push(prop.value);
    } else if (prop.name === "ORG") {
      const [first = ""] = prop.value.split(";");
      if (!org) org = first.trim();
    } else if (prop.name === "BDAY" && !birthday) {
      const match = /^(?:(\d{4})-?)?(?:--)?(\d{2})-?(\d{2})$/.exec(prop.value);
      if (match) birthday = `${match[1] ? `${match[1]}-` : ""}${match[2]}-${match[3]}`;
    }
  }
  const name = fn || nameFromN(n);
  if (!name || (emails.length === 0 && !birthday)) return null;
  return { name, emails, ...(org ? { org } : {}), ...(birthday ? { birthday } : {}) };
}

function dataToText(data: unknown): string | undefined {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return new TextDecoder().decode(data);
  return undefined;
}

/** Classify any thrown error into a ContactsFailureKind without keeping its text. */
export function classifyContactsError(err: unknown): ContactsFailureKind {
  const e = err as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
    code?: unknown;
    name?: unknown;
    message?: unknown;
  };
  const statuses = [e?.status, e?.statusCode, e?.response?.status];
  if (statuses.some((s) => s === 401 || s === 403)) return "not_connected";
  const message = typeof e?.message === "string" ? e.message : "";
  if (/unauthori[sz]ed|authentication|credentials/i.test(message)) return "not_connected";
  if (typeof e?.code === "string" && /^(ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN)$/.test(e.code)) {
    return "timed_out";
  }
  if (typeof e?.name === "string" && /^(AbortError|TimeoutError)$/.test(e.name)) return "timed_out";
  if (/timeout|timed out|abort/i.test(message)) return "timed_out";
  return "failed";
}

/** Map any thrown error to a ContactsError. The kind is the only thing kept. */
export function toContactsError(err: unknown): ContactsError {
  if (err instanceof ContactsError) return err;
  // An OAuthError from a token source maps expired -> not_connected, timed_out ->
  // timed_out, anything else -> failed. Duck-typed so no import cycle with oauth.ts.
  const e = err as { name?: unknown; kind?: unknown };
  if (e && typeof e === "object" && e.name === "OAuthError" && typeof e.kind === "string") {
    if (e.kind === "expired") return new ContactsError("not_connected");
    if (e.kind === "timed_out") return new ContactsError("timed_out");
    return new ContactsError("failed");
  }
  return new ContactsError(classifyContactsError(err));
}

/** Open a CardDAV client with the write calls the snapshot restore needs, built exactly like
 * openCarddavSession: Basic for a password, a Custom bearer through the token source for OAuth.
 * Login happens lazily on first use; callers (or the restore runner) call login(). */
export async function openCarddavWriteClient(
  creds: { user: string; secret: string },
  preset: CarddavPreset,
  tokenSource?: TokenSource,
): Promise<DavContactsWriteLike> {
  const auth = tokenSource
    ? {
        authMethod: "Custom" as const,
        authFunction: async () => ({ Authorization: "Bearer " + (await tokenSource()) }),
        credentials: { username: creds.user },
      }
    : {
        authMethod: "Basic" as const,
        credentials: { username: creds.user, password: creds.secret },
      };
  return new DAVClient({
    serverUrl: preset.serverUrl,
    ...auth,
    defaultAccountType: "carddav",
  }) as unknown as DavContactsWriteLike;
}

/** Stop reading once this many cards have been parsed, whatever matched. */
const MAX_PARSED_CARDS = 500;

/** What the adapter hands the client factory: the secret is only carried for password auth. */
export interface CarddavClientOptions {
  serverUrl: string;
  user: string;
  secret?: string;
  tokenSource?: TokenSource;
}

export function openCarddavSession(
  creds: { user: string; secret: string },
  preset: CarddavPreset,
  deps?: {
    createClient?: (opts: CarddavClientOptions) => DavContactsClientLike;
    /** Called per request through the client's auth function; failures map to ContactsError kinds. */
    tokenSource?: TokenSource;
  },
): Promise<ContactsSession> {
  return (async (): Promise<ContactsSession> => {
    const clientOpts: CarddavClientOptions = {
      serverUrl: preset.serverUrl,
      user: creds.user,
      ...(deps?.tokenSource ? { tokenSource: deps.tokenSource } : { secret: creds.secret }),
    };
    // OAuth builds a bearer header per request through the token source, so an expired
    // access token refreshes before every call; password auth stays on Basic.
    const oauthClientOpts = deps?.tokenSource
      ? {
          authMethod: "Custom" as const,
          authFunction: async () => ({ Authorization: "Bearer " + (await deps.tokenSource!()) }),
          credentials: { username: creds.user },
        }
      : {
          authMethod: "Basic" as const,
          credentials: { username: creds.user, password: creds.secret },
        };
    const client: DavContactsClientLike =
      deps?.createClient?.(clientOpts) ??
      (new DAVClient({
        serverUrl: preset.serverUrl,
        ...oauthClientOpts,
        defaultAccountType: "carddav",
      }) as unknown as DavContactsClientLike);

    // Login happens lazily once on first use.
    let loginPromise: Promise<void> | undefined;
    const ensureLogin = async (): Promise<void> => {
      if (!loginPromise) {
        loginPromise = client.login().catch((err: unknown) => {
          loginPromise = undefined;
          throw toContactsError(err);
        });
      }
      await loginPromise;
    };

    const session: ContactsSession = {
      async birthdays(): Promise<ContactBirthday[]> {
        try {
          await ensureLogin();
          const books = await client.fetchAddressBooks();
          const rows: ContactBirthday[] = [];
          let parsed = 0;
          for (const book of books) {
            if (parsed >= MAX_PARSED_CARDS) break;
            for (const card of await client.fetchVCards({ addressBook: { url: book.url } })) {
              if (parsed++ >= MAX_PARSED_CARDS) break;
              const text = dataToText(card.data);
              if (text === undefined) continue;
              const row = parseVCard(text);
              if (row?.birthday) rows.push({ name: row.name, date: row.birthday });
            }
          }
          return rows;
        } catch (err) { throw toContactsError(err); }
      },
      async find(name: string): Promise<ContactRow[]> {
        try {
          if (!name.trim()) return [];
          await ensureLogin();
          const books = await client.fetchAddressBooks();
          const rows: ContactRow[] = [];
          let parsed = 0;
          for (const book of books) {
            if (parsed >= MAX_PARSED_CARDS || rows.length >= CONTACTS_FIND_MAX) break;
            const cards = await client.fetchVCards({ addressBook: { url: book.url } });
            for (const card of cards) {
              if (parsed >= MAX_PARSED_CARDS || rows.length >= CONTACTS_FIND_MAX) break;
              parsed++;
              const text = dataToText(card.data);
              if (text === undefined) continue;
              const card_ = parseVCard(text);
              if (!card_ || card_.emails.length === 0 || !matchesName(name, card_.name)) continue;
              rows.push({
                id: "",
                name: card_.name,
                emails: card_.emails,
                ...(card_.org ? { org: card_.org } : {}),
              });
            }
          }
          return rows.slice(0, CONTACTS_FIND_MAX).map((row, i) => ({ ...row, id: `c${i + 1}` }));
        } catch (err) {
          throw toContactsError(err);
        }
      },

      async close(): Promise<void> {
        // tsdav keeps no long-lived connection; nothing to release.
      },
    };

    return session;
  })();
}
