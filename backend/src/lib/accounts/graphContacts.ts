/** CONTACTS-RESOLVE-01: the Microsoft Graph contacts adapter behind the
 * ContactsSession seam. Plain fetch against one fixed host, https://graph.microsoft.com/v1.0;
 * the query becomes an encoded filter value only. Graph has no $search for contacts,
 * so find uses startswith filters on displayName, givenName and surname. Errors
 * crossing the seam are ContactsError whose message is only the kind string:
 * never server text, never the token, no logging. */

import {
  CONTACTS_FIND_MAX,
  ContactRow,
  ContactsError,
  ContactsFailureKind,
  ContactsSession,
  matchesName,
} from "./contactsSession";
import type { TokenSource } from "./mailSession";

export const GRAPH_HOST = "https://graph.microsoft.com";
const GRAPH_BASE = `${GRAPH_HOST}/v1.0`;

const REQUEST_TIMEOUT_MS = 20_000;

/** How many characters of the query go into the filter. */
const MAX_FILTER_CHARS = 60;

/** Pages followed through @odata.nextLink, beyond the first response. */
const MAX_PAGES = 2;

/** OAuth scopes for the contacts connection; read-only base list. */
export const GRAPH_CONTACTS_SCOPES = ["offline_access", "Contacts.Read"];

/** Read-only by default; write adds Contacts.ReadWrite alongside it, each named once. */
export function graphContactsScopes(write = false): string[] {
  return write ? [...GRAPH_CONTACTS_SCOPES, "Contacts.ReadWrite"] : [...GRAPH_CONTACTS_SCOPES];
}

interface GraphEmailAddress {
  address?: unknown;
  name?: unknown;
}

interface GraphContact {
  id?: unknown;
  displayName?: unknown;
  emailAddresses?: unknown;
  companyName?: unknown;
}

/** Map an HTTP status to a kind. Never keeps the server text. */
function statusKind(status: number): ContactsFailureKind {
  if (status === 401 || status === 403) return "not_connected";
  return "failed";
}

/** Map an OAuthError-shaped throw from the token source to a ContactsFailureKind. */
function tokenFailureKind(err: unknown): ContactsFailureKind {
  const e = err as { name?: unknown; kind?: unknown };
  if (e && typeof e === "object" && e.name === "OAuthError" && typeof e.kind === "string") {
    if (e.kind === "expired") return "not_connected";
    if (e.kind === "timed_out") return "timed_out";
    return "failed";
  }
  return "failed";
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Graph filter string for a query: single quotes doubled, capped, then URL-encoded. */
function contactsFilter(query: string): string {
  const q = query.trim().slice(0, MAX_FILTER_CHARS).replace(/'/g, "''");
  const lit = `'${q}'`;
  return `startswith(displayName,${lit}) or startswith(givenName,${lit}) or startswith(surname,${lit})`;
}

/** One contact reduced to the seam row; null when the name or an email is missing. */
function toRow(contact: GraphContact): Omit<ContactRow, "id"> | null {
  const name = str(contact.displayName).trim();
  const emails = Array.isArray(contact.emailAddresses)
    ? (contact.emailAddresses as GraphEmailAddress[])
        .map((entry) => str(entry.address).trim())
        .filter(Boolean)
    : [];
  if (!name || emails.length === 0) return null;
  const org = str(contact.companyName).trim();
  return { name, emails, ...(org ? { org } : {}) };
}

export interface GraphContactsSessionDeps {
  tokenSource: TokenSource;
  fetch?: typeof fetch;
}

export async function openGraphContactsSession(
  deps: GraphContactsSessionDeps,
): Promise<ContactsSession> {
  // Keep the global fetch bound to its own receiver; tests inject a fake.
  const doFetch =
    deps.fetch ?? ((url: string | URL | Request, init?: RequestInit) => globalThis.fetch(url, init));

  /** One Graph call: fixed base, bearer token, 20 s timeout, nothing of the response kept on error. */
  const getJson = async (url: string): Promise<unknown> => {
    const headers: Record<string, string> = { Accept: "application/json" };
    try {
      headers.Authorization = `Bearer ${await deps.tokenSource()}`;
    } catch (err) {
      throw new ContactsError(tokenFailureKind(err));
    }
    let res: Response;
    try {
      res = await doFetch(url, { method: "GET", headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      // Network failure or abort: keep nothing of the original error.
      throw new ContactsError("timed_out");
    }
    if (!res.ok) {
      throw new ContactsError(statusKind(res.status));
    }
    try {
      return (await res.json()) as unknown;
    } catch {
      throw new ContactsError("failed");
    }
  };

  const session: ContactsSession = {
    async find(name: string): Promise<ContactRow[]> {
      try {
        const query = name.trim();
        if (!query) return [];
        const params = {
          $select: "displayName,emailAddresses,companyName",
          $top: "100",
          $filter: contactsFilter(query),
        };
        let url = `${GRAPH_BASE}/me/contacts?${new URLSearchParams(params).toString()}`;
        const rows: Omit<ContactRow, "id">[] = [];
        for (let page = 0; page <= MAX_PAGES; page++) {
          const json = (await getJson(url)) as { value?: unknown; "@odata.nextLink"?: unknown };
          const value = Array.isArray(json?.value) ? (json.value as GraphContact[]) : [];
          for (const contact of value) {
            const row = toRow(contact);
            if (row && matchesName(query, row.name)) rows.push(row);
          }
          const next = str(json?.["@odata.nextLink"]);
          // Follow a continuation link only when it stays on the fixed Graph origin.
          if (!next.startsWith(`${GRAPH_HOST}/`) || page === MAX_PAGES) break;
          url = next;
        }
        return rows.slice(0, CONTACTS_FIND_MAX).map((row, i) => ({ ...row, id: `c${i + 1}` }));
      } catch (err) {
        throw err instanceof ContactsError ? err : new ContactsError("failed");
      }
    },

    async close(): Promise<void> {
      // Fetch keeps no long-lived connection; nothing to release.
    },
  };

  return session;
}
