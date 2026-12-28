/** GOOGLE-01: the Google preset on the IMAP, SMTP and CalDAV adapters. The fake
 * identity provider and DB setup follow oauth.test.ts; the fake clients follow
 * imap.test.ts. No network, and no canary token may reach an error message. */
import { beforeEach, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";

import { openCaldavSession, type DavCalendarLike, type DavClientLike } from "./caldav";
import { CalendarError } from "./calendarSession";
import {
  ICLOUD_PRESET,
  openImapSession,
  searchCriteria,
  type ImapFetchedMessage,
  type ImapLike,
  type SmtpTransportLike,
} from "./imap";
import { MailError, type SendIntentStore } from "./mailSession";
import { OAuthError, linkFromGrant, type OAuthDeps, type OAuthGrant } from "./oauth";
import { listAccounts } from "./store";
import {
  GOOGLE_CALDAV_PRESET,
  GOOGLE_IMAP_PRESET,
  GOOGLE_SCOPES,
  GOOGLE_SMTP_PRESET,
  gmailRawQuery,
  googleTokenSource,
} from "./google";

const ACCESS_1 = "ACCESS-CANARY-1";
const ACCESS_2 = "ACCESS-CANARY-2";
const REFRESH_1 = "REFRESH-CANARY-1";
const REFRESH_2 = "REFRESH-CANARY-2";

const GOOGLE_TOKEN = "https://oauth2.example/token";
const GOOGLE_REVOKE = "https://oauth2.example/revoke";

let calls: string[];

interface IdpOptions {
  refresh?: () => Response;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** The fake identity provider (the oauth.test.ts shape, Google only). */
function idp(options: IdpOptions = {}): typeof fetch {
  const googleDoc = {
    issuer: "https://accounts.google.com",
    authorization_endpoint: "https://accounts.google.example/authorize",
    token_endpoint: GOOGLE_TOKEN,
    revocation_endpoint: GOOGLE_REVOKE,
    response_types_supported: ["code"],
  };
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : (input as Request).url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && url.includes("/.well-known/")) return json(googleDoc);
    if (method === "POST" && url === GOOGLE_REVOKE) return json({});
    if (method === "POST" && url === GOOGLE_TOKEN) {
      const form = new URLSearchParams(String(init?.body ?? ""));
      const grantType = form.get("grant_type");
      calls.push(`token:${grantType}`);
      if (grantType === "refresh_token") {
        return (options.refresh ?? (() => json({ access_token: ACCESS_2, refresh_token: REFRESH_2, expires_in: 3600, scope: "mail.read", token_type: "Bearer" })))();
      }
      return json({ error: "unsupported_grant_type" }, 400);
    }
    return json({ error: "not_found" }, 404);
  }) as unknown as typeof fetch;
}

const CREDS = (p: string) => ({ clientId: `${p}-client-id`, clientSecret: `${p}-client-secret` });

function deps(over: OAuthDeps & { fetch: typeof fetch }): OAuthDeps {
  return { fetch: over.fetch, clientCreds: over.clientCreds ?? CREDS, ...(over.now ? { now: over.now } : {}) };
}

function person(): { id: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning({ id: people.id }).get();
}

function grant(accessToken: string, refreshToken: string, expiresAt: string): OAuthGrant {
  return { provider: "google", accessToken, refreshToken, expiresAt, scopes: [GOOGLE_SCOPES.mail] };
}

/** Link a Google account whose cached access token expired an hour ago. */
function linkedExpiredAccess(a: { id: string }): string {
  const wire = linkFromGrant(
    a.id,
    { provider: "google", account: "sage@example.com", verbs: ["mail_read", "mail_send", "calendar_read"], provenance: "Linked in Settings" },
    grant(ACCESS_1, REFRESH_1, new Date(Date.now() - 3600_000).toISOString()),
  );
  return wire.id;
}

/** Fake imap client (imap.test.ts style) recording the search criteria and appends. */
interface ImapCapture {
  searchCriteria: unknown;
  searchCriteriaHistory?: unknown[];
  appends: { path: string; content: string | Buffer; flags?: string[] }[];
}

/** Lets the fakes call the session's token source where tsdav would. */
let loginAtLogin: () => Promise<string> = async () => "unused";

function makeFakeImap(capture: ImapCapture): ImapLike {
  const empty = (): ImapFetchedMessage => ({ uid: 0, envelope: {}, flags: [] });
  return {
    async connect() {},
    async getMailboxLock() {
      return {};
    },
    async search(_name, criteria) {
      capture.searchCriteria = criteria;
      capture.searchCriteriaHistory?.push(criteria);
      return [];
    },
    async fetch(_name, uids) {
      const out = new Map<number, ImapFetchedMessage>();
      for (const uid of uids) out.set(uid, empty());
      return out;
    },
    async fetchOne(_name, uid) {
      return { uid, bodyStructure: [] };
    },
    async download() {
      return { content: Buffer.from("") };
    },
    async append(path, content, flags) {
      capture.appends.push({ path, content, flags });
      return {};
    },
    async logout() {},
  };
}

// The migration for linked_accounts is created by the dispatcher; this mirrors oauth.test.ts so the file passes either way.
db.run(sql`CREATE TABLE IF NOT EXISTS linked_accounts (
  id text primary key not null,
  person_id text not null references people(id),
  provider text not null,
  account text not null,
  label text,
  auth text not null,
  verbs text not null,
  granted_scopes text default '[]' not null,
  status text not null,
  expires_at text,
  last_checked_at text,
  secret_encrypted text not null,
  created_at text not null,
  revoked_at text,
  provenance text not null,
  hlc text not null,
  updated_at text not null
)`);
beforeEach(() => { calls = []; db.delete(linkedAccounts).run(); });

test("a token refreshes before a call", async () => {
  const a = person();
  const accountId = linkedExpiredAccess(a);
  const d = deps({ fetch: idp(), now: () => Date.now() });
  const capture: ImapCapture = { searchCriteria: undefined, appends: [] };
  capture.searchCriteriaHistory = [];
  let seenAuth: Record<string, unknown> | undefined;
  const session = await openImapSession(
    { user: "sage@example.com", secret: "" },
    GOOGLE_IMAP_PRESET,
    {
      createClient: (opts) => {
        seenAuth = opts.auth as Record<string, unknown>;
        return makeFakeImap(capture);
      },
      tokenSource: googleTokenSource(a, accountId, "mail_read", d),
    },
  );
  expect(calls).toEqual(["token:refresh_token"]); // the expired cache entry forced a refresh at the idp
  expect(seenAuth).toBeDefined();
  expect(seenAuth!["accessToken"]).toBe(ACCESS_2);
  expect(seenAuth!["pass"]).toBeUndefined();
  expect(JSON.stringify(seenAuth)).not.toContain("CANARY-1"); // the stale access token never reached the client
  await session.close();
});

test("search uses Gmail's dialect", async () => {
  const q = { from: "bob", subject: "lunch plans", since: "2026-01-02T00:00:00.000Z", unread: true };
  // exact query for one input; a value with a space is quoted
  expect(gmailRawQuery(q)).toBe('from:bob subject:"lunch plans" after:2026/01/02 is:unread');
  expect(gmailRawQuery({ text: "hello world" })).toBe('"hello world"');
  expect(gmailRawQuery({ from: 'bo"b' })).toBe('from:"bob"'); // inner quotes removed, value quoted

  const capture: ImapCapture = { searchCriteria: undefined, appends: [] };
  capture.searchCriteriaHistory = [];
  const gmail = await openImapSession({ user: "sage@example.com", secret: "s" }, GOOGLE_IMAP_PRESET, {
    createClient: () => makeFakeImap(capture),
  });
  await gmail.search(q);
  expect(capture.searchCriteria).toEqual({ gmraw: 'from:bob subject:"lunch plans" after:2026/01/02 is:unread' });
  await gmail.close();

  const icloud = await openImapSession({ user: "sage@example.com", secret: "s" }, ICLOUD_PRESET, {
    createClient: () => makeFakeImap(capture),
  });
  await icloud.search(q);
  expect(capture.searchCriteriaHistory?.[1]).toEqual(searchCriteria(q));
  await icloud.close();
});

test("no Sent append for the Google preset", async () => {
  const a = person();
  const accountId = linkedExpiredAccess(a);
  const d = deps({ fetch: idp(), now: () => Date.now() });
  const capture: ImapCapture = { searchCriteria: undefined, appends: [] };
  const transportCreds: { user: string; secret: string; accessToken?: string }[] = [];
  const transport: SmtpTransportLike = { async sendMail() { return {}; } };
  const intents: SendIntentStore = { async begin() {}, async settle() {} };
  const session = await openImapSession(
    { user: "sage@example.com", secret: "" },
    GOOGLE_IMAP_PRESET,
    { createClient: () => makeFakeImap(capture), tokenSource: googleTokenSource(a, accountId, "mail_send", d) },
    {
      preset: GOOGLE_SMTP_PRESET,
      intents,
      createTransport: (_preset, creds) => {
        transportCreds.push(creds);
        return transport;
      },
    },
  );
  const result = await session.send({ to: ["marlow@example.com"], subject: "hi", text: "there" });
  expect(result.sentCopy).toBe("server_saved");
  expect(capture.appends).toHaveLength(0); // smtpSavesSent: the fake client's append never ran
  const sent = transportCreds[transportCreds.length - 1]!; // the transport built for this send
  expect(sent.accessToken).toBe(ACCESS_2);
  expect(GOOGLE_SMTP_PRESET.smtpSavesSent).toBe(true);
  expect(GOOGLE_SMTP_PRESET.sentFolder).toBe("[Gmail]/Sent Mail");
  await session.close();
});

test("an expired refresh marks the account expired", async () => {
  const a = person();
  const accountId = linkedExpiredAccess(a);
  const d = deps({
    fetch: idp({ refresh: () => json({ error: "invalid_grant", error_description: "refused" }, 400) }),
    now: () => Date.now(),
  });
  let clientBuilt = false;
  let thrown: unknown;
  try {
    await openImapSession(
      { user: "sage@example.com", secret: "" },
      GOOGLE_IMAP_PRESET,
      {
        createClient: () => {
          clientBuilt = true;
          return makeFakeImap({ searchCriteria: undefined, appends: [] });
        },
        tokenSource: googleTokenSource(a, accountId, "mail_read", d),
      },
    );
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(MailError);
  expect((thrown as MailError).kind).toBe("not_connected");
  expect(clientBuilt).toBe(false); // the token failure threw before any client was built or connected
  expect(listAccounts(a.id)[0]!.status).toBe("expired");
});

test("caldav takes its bearer token from the source and maps expiry", async () => {
  let sawTokenSource = false;
  let loginToken: () => Promise<string> = async () => "unused";
  const client: DavClientLike = {
    async login() {
      // tsdav's Custom auth function calls the source per request; the fake calls it at login.
      await loginToken();
    },
    async fetchCalendars() {
      return [] satisfies DavCalendarLike[];
    },
    async fetchCalendarObjects() {
      return [];
    },
  };
  const session = await openCaldavSession({ user: "sage@example.com", secret: "" }, GOOGLE_CALDAV_PRESET, {
    createClient: (opts) => {
      sawTokenSource = typeof opts.tokenSource === "function";
      loginToken = opts.tokenSource!;
      return client;
    },
    tokenSource: async () => {
      throw new OAuthError("expired");
    },
  });
  expect(sawTokenSource).toBe(true);
  let caught: unknown;
  try {
    await session.calendars();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(CalendarError);
  expect((caught as CalendarError).kind).toBe("not_connected");
  expect(GOOGLE_CALDAV_PRESET.serverUrl).toBe("https://apidata.googleusercontent.com/caldav/v2/");
});

test("no token appears in an error or a message", async () => {
  const a = person();
  const accountId = linkedExpiredAccess(a);
  const refused = deps({
    fetch: idp({ refresh: () => json({ error: "invalid_grant" }, 400) }),
    now: () => Date.now(),
  });
  const strings: string[] = [];
  const capture: ImapCapture = { searchCriteria: undefined, appends: [] };
  try {
    await openImapSession(
      { user: "sage@example.com", secret: "" },
      GOOGLE_IMAP_PRESET,
      { createClient: () => makeFakeImap(capture), tokenSource: googleTokenSource(a, accountId, "mail_read", refused) },
    );
  } catch (err) {
    strings.push(`${(err as Error).name}: ${(err as Error).message}`, String(err));
  }
  const caldavSession = await openCaldavSession({ user: "sage@example.com", secret: "" }, GOOGLE_CALDAV_PRESET, {
    createClient: (opts) => {
      loginAtLogin = opts.tokenSource!;
      return {
        async login() {
          await loginAtLogin();
        },
        async fetchCalendars() {
          return [] satisfies DavCalendarLike[];
        },
        async fetchCalendarObjects() {
          return [];
        },
      };
    },
    tokenSource: googleTokenSource(a, accountId, "calendar_read", refused),
  });
  try {
    await caldavSession.calendars();
  } catch (err) {
    strings.push(`${(err as Error).name}: ${(err as Error).message}`, String(err));
  }
  expect(strings.length).toBe(4);
  expect(strings.join("\n")).not.toContain("CANARY");
});
