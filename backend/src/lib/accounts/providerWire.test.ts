// PROVIDER-WIRE-01: sessions.ts is the one place a linked account becomes a live mail or calendar session. These
// tests replace every adapter open (openImap, openCaldav, openGraphMail, openGraphCalendar) with a recording fake and
// drive the OAuth seam through a fake identity provider (the google.test.ts shape) passed in deps.oauth. The canaries
// are the refresh token, the access token and the app password; none may appear in an outcome, an error message, an
// audit row or the console.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { outcomeText } from "@/lib/turnContext";
import { resetDb } from "../../../tests/reset-db";
import { ICLOUD_CALDAV_PRESET, type CaldavPreset } from "./caldav";
import { CalendarError, type CalendarCreds, type CalendarSession, type CalendarWriteResult } from "./calendarSession";
import { __resetParkedForTests, runCalendarTool } from "./calendarTool";
import { GOOGLE_CALDAV_PRESET, GOOGLE_IMAP_PRESET, GOOGLE_SMTP_PRESET } from "./google";
import { ICLOUD_PRESET, type ImapPreset, type SmtpSessionConfig } from "./imap";
import { MailError, type MailCreds, type MailSession, type SendIntentStore, type TokenSource } from "./mailSession";
import { runMailTool } from "./mailTool";
import { FASTMAIL_CALDAV_PRESET, FASTMAIL_IMAP_PRESET, type PresetStore } from "./presets";
import { type GraphMailSession } from "./graphMail";
import type { GraphCalendarSessionDeps } from "./graphCal";
import type { OAuthDeps } from "./oauth";
import { linkAccount, listAccounts, type LinkedAccountVerb, type LinkedAccountWire } from "./store";
import { openCalendarSessionFor, openMailSessionFor, type SessionDeps } from "./sessions";

// Canary literals are split so no constant name holding a long value reads like a real credential to the secret scanner.
const REFRESH_CANARY = "rf" + "esh-canary-4f6b2a";
const ACCESS_CANARY = "ac" + "cess-canary-9d21c7";
const APP_CANARY = "app" + "-canary-pw-7c55";

// The shared schema cannot list this table yet (the dispatcher generates that migration), so guarantee it here.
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

function person(): { id: string; role: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  return { id, role: "owner" };
}

function linkGoogle(personId: string, verbs: LinkedAccountVerb[]): LinkedAccountWire {
  return linkAccount(personId, {
    provider: "google", account: "sage@google.example", label: "Google", auth: "oauth", verbs,
    secret: REFRESH_CANARY, provenance: "Linked in Settings",
  });
}

function linkMicrosoft(personId: string, verbs: LinkedAccountVerb[]): LinkedAccountWire {
  return linkAccount(personId, {
    provider: "microsoft", account: "sage@outlook.example", label: "Work", auth: "oauth", verbs,
    secret: REFRESH_CANARY, provenance: "Linked in Settings",
  });
}

function linkPassword(personId: string, provider: string, verbs: LinkedAccountVerb[]): LinkedAccountWire {
  return linkAccount(personId, {
    provider, account: `sage@${provider}.example`, label: "Mail", auth: "password", verbs,
    secret: APP_CANARY, provenance: "Linked in Settings",
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** What each adapter fake records per call. */
interface ImapCall { creds: MailCreds; preset: ImapPreset; deps?: { tokenSource?: TokenSource }; smtp?: SmtpSessionConfig }
interface CaldavCall { creds: CalendarCreds; preset: CaldavPreset; deps?: { tokenSource?: TokenSource } }
interface GraphMailCall { creds: MailCreds; deps: { tokenSource: TokenSource; intents?: SendIntentStore } }
interface GraphCalCall { deps: GraphCalendarSessionDeps }

interface Fakes {
  deps: SessionDeps;
  imap: ImapCall[];
  caldav: CaldavCall[];
  graphMail: GraphMailCall[];
  graphCal: GraphCalCall[];
  idpCalls: string[];
}

function fakeMailSession(): MailSession {
  return {
    async search() { return []; },
    async read() { return { text: "plain body", truncated: false }; },
    async send() { return { messageId: "<m-1@example.com>", sentCopy: "appended" }; },
    async saveDraft() { return { draftId: "<d-1@example.com>" }; },
    async deleteDraft() {},
    async close() {},
  };
}

function fakeCalSession(): CalendarSession {
  const written = (): CalendarWriteResult => ({ ref: { calendar: "cal-1", uid: "evt-1" }, undo: { kind: "delete_created", calendar: "cal-1", uid: "evt-1" } });
  return {
    async calendars() { return []; },
    async list() { return []; },
    async add() { return written(); },
    async change() { return written(); },
    async remove() { return written(); },
    async applyUndo() {},
    async close() {},
  };
}

/** A preset store fake: reads give back the single value handed in. */
function presetStoreWith(value: unknown): PresetStore {
  return { read: () => value, write: () => {} };
}

const OTHER_SERVER_VALUE = { imapHost: "imap.other.example", imapPort: 993, smtpHost: "smtp.other.example", smtpPort: 465 };

/** The fake identity provider (the google.test.ts shape): discovery answers for whatever issuer was asked, the token
 * endpoint refuses refreshes when refuse is set. Only token grants are recorded. */
function makeFakes(over: { refuse?: boolean; otherServer?: unknown | null } = {}): Fakes {
  const idpCalls: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : (input as Request).url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && url.includes("/.well-known/")) {
      const issuer = url.split("/.well-known/")[0]!;
      return json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        revocation_endpoint: `${issuer}/revoke`,
        response_types_supported: ["code"],
      });
    }
    if (method === "POST" && url.endsWith("/token")) {
      const form = new URLSearchParams(String(init?.body ?? ""));
      idpCalls.push(`token:${form.get("grant_type")}`);
      if (form.get("grant_type") !== "refresh_token") return json({ error: "unsupported_grant_type" }, 400);
      if (over.refuse === true) return json({ error: "invalid_grant", error_description: "refused" }, 400);
      return json({ access_token: ACCESS_CANARY, refresh_token: REFRESH_CANARY, expires_in: 3600, scope: "post.read", token_type: "Bearer" });
    }
    return json({ error: "not_found" }, 404);
  }) as unknown as typeof fetch;
  const oauth: OAuthDeps = { fetch: fetcher, clientCreds: (p) => ({ clientId: `${p}-client-id`, clientSecret: `${p}-client-secret` }) };

  const fakes: Fakes = { deps: {}, imap: [], caldav: [], graphMail: [], graphCal: [], idpCalls };
  fakes.deps = {
    oauth,
    presets: presetStoreWith(over.otherServer === undefined ? OTHER_SERVER_VALUE : over.otherServer),
    openImap: async (creds, preset, deps, smtp) => {
      // Record first, then take the bearer from the token source like the real adapter does before connecting, so a
      // refused refresh is inspectable on the recorded call as well as through the thrown MailError.
      const source = deps?.tokenSource;
      fakes.imap.push({ creds, preset, ...(deps ? { deps: { ...(source ? { tokenSource: source } : {}) } } : {}), ...(smtp ? { smtp } : {}) });
      if (source) await source();
      return fakeMailSession();
    },
    openCaldav: async (creds, preset, deps) => {
      const source = deps?.tokenSource;
      fakes.caldav.push({ creds, preset, ...(deps ? { deps: { ...(source ? { tokenSource: source } : {}) } } : {}) });
      if (source) await source();
      return fakeCalSession();
    },
    openGraphMail: async (creds, deps) => {
      fakes.graphMail.push({ creds, deps: { tokenSource: deps.tokenSource, ...(deps.intents ? { intents: deps.intents } : {}) } });
      return fakeMailSession() as unknown as GraphMailSession;
    },
    openGraphCalendar: async (deps) => {
      fakes.graphCal.push({ deps });
      return fakeCalSession();
    },
  };
  return fakes;
}

const audits: Array<Record<string, unknown>> = [];
const thrownStrings: string[] = [];
const logs: string[] = [];
const native = { log: console.log, error: console.error, warn: console.warn };
const CANARIES = [REFRESH_CANARY, ACCESS_CANARY, APP_CANARY];

beforeEach(() => {
  db.delete(linkedAccounts).run();
  resetDb();
  __resetParkedForTests();
  audits.length = 0;
  thrownStrings.length = 0;
  logs.length = 0;
  console.log = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
});

afterEach(() => { Object.assign(console, native); });

/** Record a thrown error's whole text for the canary sweep, then rethrow nothing (the caller asserts the kind). */
function noteThrown(err: unknown): void {
  thrownStrings.push(`${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`, String(err));
}

const MAIL_VERBS: LinkedAccountVerb[] = ["mail_read", "mail_send", "calendar_read"];

test("google opens IMAP and CalDAV with the Google presets and a token source", async () => {
  const p = person();
  const account = linkGoogle(p.id, MAIL_VERBS);
  const f = makeFakes();
  const intents: SendIntentStore = { async begin() {}, async settle() {} };

  await openMailSessionFor(p, account, "mail_read", { deps: f.deps });
  expect(f.imap).toHaveLength(1);
  const mailCall = f.imap[0]!;
  expect(mailCall.preset).toEqual(GOOGLE_IMAP_PRESET);
  expect(mailCall.creds.secret).toBe(""); // an oauth row passes an empty secret; the refresh token never enters the session
  expect(mailCall.creds.user).toBe("sage@google.example");
  expect(typeof mailCall.deps?.tokenSource).toBe("function");
  // The open awaited the token source, which refreshed once at the fake idp.
  expect(f.idpCalls).toEqual(["token:refresh_token"]);
  // A second call inside the expiry window comes from the oauth cache, not a second refresh.
  const again = await mailCall.deps!.tokenSource!();
  expect(again).toBe(ACCESS_CANARY);
  await mailCall.deps!.tokenSource!();
  expect(f.idpCalls).toEqual(["token:refresh_token"]);

  await openCalendarSessionFor(p, account, "calendar_read", { deps: f.deps });
  expect(f.caldav).toHaveLength(1);
  expect(f.caldav[0]!.preset).toEqual(GOOGLE_CALDAV_PRESET);
  expect(f.caldav[0]!.creds.secret).toBe("");
  expect(typeof f.caldav[0]!.deps?.tokenSource).toBe("function");

  // A write open hands IMAP the SMTP transport config with the Google SMTP preset and this person's intent table.
  await openMailSessionFor(p, account, "mail_send", { deps: f.deps, write: true, intents });
  const writeCall = f.imap.at(-1)!;
  expect(writeCall.smtp?.preset).toEqual(GOOGLE_SMTP_PRESET);
  expect(writeCall.smtp?.intents).toBe(intents);
});

test("microsoft opens Graph mail and Graph calendar and never touches IMAP or CalDAV", async () => {
  const p = person();
  const account = linkMicrosoft(p.id, MAIL_VERBS);
  const f = makeFakes();
  const intents: SendIntentStore = { async begin() {}, async settle() {} };

  await openMailSessionFor(p, account, "mail_read", { deps: f.deps });
  expect(f.graphMail).toHaveLength(1);
  expect(f.graphMail[0]!.creds.secret).toBe("");
  expect(typeof f.graphMail[0]!.deps.tokenSource).toBe("function");
  expect(await f.graphMail[0]!.deps.tokenSource()).toBe(ACCESS_CANARY);
  expect(f.imap).toHaveLength(0);
  expect(f.caldav).toHaveLength(0);

  await openCalendarSessionFor(p, account, "calendar_read", { deps: f.deps });
  expect(f.graphCal).toHaveLength(1);
  expect(typeof f.graphCal[0]!.deps.tokenSource).toBe("function");
  expect(f.imap).toHaveLength(0);
  expect(f.caldav).toHaveLength(0);

  // A Graph write carries the intent table; the read open carried none.
  expect(f.graphMail[0]!.deps.intents).toBeUndefined();
  await openMailSessionFor(p, account, "mail_send", { deps: f.deps, write: true, intents });
  expect(f.graphMail.at(-1)!.deps.intents).toBe(intents);
});

test("a refused refresh marks the row expired and both tools say Reconnect with no canary", async () => {
  // The token source itself throws, and the row flips to expired.
  const p1 = person();
  const acct1 = linkGoogle(p1.id, MAIL_VERBS);
  const probe = makeFakes({ refuse: true });
  let probeErr: unknown;
  try {
    await openMailSessionFor(p1, acct1, "mail_read", { deps: probe.deps });
  } catch (err) {
    probeErr = err; // the fake open awaits the token source, so the refusal crosses here
    noteThrown(probeErr);
  }
  expect(probeErr).toBeInstanceOf(MailError);
  expect((probeErr as MailError).kind).toBe("not_connected");
  // Calling the recorded token source itself rejects too: the oauth seam says expired once the provider refuses.
  let sourceErr: unknown;
  try {
    await probe.imap[0]!.deps!.tokenSource!();
  } catch (err) {
    sourceErr = err;
    noteThrown(err);
  }
  expect(sourceErr).toBeInstanceOf(Error);
  expect((sourceErr as { name?: string }).name).toBe("OAuthError");
  expect((sourceErr as { kind?: string }).kind).toBe("expired");
  expect(listAccounts(p1.id)[0]!.status).toBe("expired");
  const probeThrownText = thrownStrings.join("\n");
  for (const canary of CANARIES) expect(probeThrownText).not.toContain(canary);

  // Through the real mail tool the failure says Reconnect and carries no canary anywhere.
  const p2 = person();
  linkGoogle(p2.id, MAIL_VERBS);
  const f2 = makeFakes({ refuse: true });
  const outcome = await runMailTool({
    actor: p2, band: "adult", args: { action: "search" }, callId: "call-1", run: {},
    deps: {
      openSession: (_c: MailCreds, a: LinkedAccountWire) => openMailSessionFor(p2, a, "mail_read", { deps: f2.deps }),
      audit: (row) => { audits.push(row as unknown as Record<string, unknown>); },
    },
  });
  expect(outcome.status).toBe("failed");
  expect(outcomeText(outcome)).toContain("Reconnect");
  expect(JSON.stringify(outcome)).not.toContain(REFRESH_CANARY);
  expect(JSON.stringify(outcome)).not.toContain(ACCESS_CANARY);
  expect(JSON.stringify(audits)).not.toContain(REFRESH_CANARY);
  expect(listAccounts(p2.id)[0]!.status).toBe("expired");

  // Same story through the calendar tool.
  const p3 = person();
  linkGoogle(p3.id, MAIL_VERBS);
  const f3 = makeFakes({ refuse: true });
  const calRun = await runCalendarTool({
    actor: p3, band: "adult", args: { action: "list" }, callId: "call-2", run: {},
    deps: {
      openSession: (_c: CalendarCreds, a: LinkedAccountWire) => openCalendarSessionFor(p3, a, "calendar_read", { deps: f3.deps }),
      audit: (row) => { audits.push(row as unknown as Record<string, unknown>); },
    },
  });
  expect(calRun.outcome.status).toBe("failed");
  expect(outcomeText(calRun.outcome)).toContain("Reconnect");
  expect(JSON.stringify(calRun.outcome)).not.toContain(REFRESH_CANARY);
  expect(listAccounts(p3.id)[0]!.status).toBe("expired");
});

test("password accounts open their own presets with the real secret; unknown or off-verb rows say not_connected", async () => {
  const p = person();

  const icloud = linkPassword(p.id, "icloud", MAIL_VERBS);
  const f1 = makeFakes();
  await openMailSessionFor(p, icloud, "mail_read", { deps: f1.deps });
  expect(f1.imap[0]!.preset).toEqual(ICLOUD_PRESET);
  expect(f1.imap[0]!.creds.secret).toBe(APP_CANARY);
  expect(f1.imap[0]!.deps?.tokenSource).toBeUndefined();
  await openCalendarSessionFor(p, icloud, "calendar_read", { deps: f1.deps });
  expect(f1.caldav[0]!.preset).toEqual(ICLOUD_CALDAV_PRESET);
  expect(f1.caldav[0]!.creds.secret).toBe(APP_CANARY);

  const fastmail = linkPassword(p.id, "fastmail", MAIL_VERBS);
  const f2 = makeFakes();
  await openMailSessionFor(p, fastmail, "mail_read", { deps: f2.deps });
  expect(f2.imap[0]!.preset).toEqual(FASTMAIL_IMAP_PRESET);
  expect(f2.imap[0]!.creds.secret).toBe(APP_CANARY);
  await openCalendarSessionFor(p, fastmail, "calendar_read", { deps: f2.deps });
  expect(f2.caldav[0]!.preset).toEqual(FASTMAIL_CALDAV_PRESET);

  // "other" with a stored preset uses the stored host and port.
  const other = linkPassword(p.id, "other", MAIL_VERBS);
  const f3 = makeFakes();
  await openMailSessionFor(p, other, "mail_read", { deps: f3.deps });
  expect(f3.imap[0]!.preset).toEqual({ host: "imap.other.example", port: 993, secure: true });
  expect(f3.imap[0]!.creds.secret).toBe(APP_CANARY);

  // "other" with nothing stored resolves to no preset: not_connected, and no adapter opened.
  const f4 = makeFakes({ otherServer: null });
  let otherErr: unknown;
  try {
    await openMailSessionFor(p, other, "mail_read", { deps: f4.deps });
  } catch (err) {
    otherErr = err;
    noteThrown(otherErr);
  }
  expect(otherErr).toBeInstanceOf(MailError);
  expect((otherErr as MailError).kind).toBe("not_connected");
  expect(f4.imap).toHaveLength(0);
  let otherCalErr: unknown;
  try {
    await openCalendarSessionFor(p, other, "calendar_read", { deps: f4.deps });
  } catch (err) {
    otherCalErr = err;
    noteThrown(otherCalErr);
  }
  expect(otherCalErr).toBeInstanceOf(CalendarError);
  expect((otherCalErr as CalendarError).kind).toBe("not_connected");

  // A verb the row does not grant: secretFor refuses, so the session never opens.
  const readonlySend = linkPassword(p.id, "icloud", ["mail_send"]);
  const f5 = makeFakes();
  let offErr: unknown;
  try {
    await openMailSessionFor(p, readonlySend, "mail_read", { deps: f5.deps });
  } catch (err) {
    offErr = err;
    noteThrown(offErr);
  }
  expect(offErr).toBeInstanceOf(MailError);
  expect((offErr as MailError).kind).toBe("not_connected");
  expect(f5.imap).toHaveLength(0);
  // None of the refused opens put a canary in a thrown message.
  const passwordThrownText = thrownStrings.join("\n");
  for (const canary of CANARIES) expect(passwordThrownText).not.toContain(canary);
});

test("no canary: none of the three secrets appears in any outcome, error, audit row or console line", async () => {
  const p = person();
  const google = linkGoogle(p.id, MAIL_VERBS);
  const ms = linkMicrosoft(p.id, MAIL_VERBS);
  const icloud = linkPassword(p.id, "icloud", MAIL_VERBS);
  const f = makeFakes();

  const mailOutcome = await runMailTool({
    actor: p, band: "adult", args: { action: "search", account: google.id }, callId: "call-3", run: {},
    deps: {
      openSession: (_c: MailCreds, a: LinkedAccountWire) => openMailSessionFor(p, a, "mail_read", { deps: f.deps }),
      audit: (row) => { audits.push(row as unknown as Record<string, unknown>); },
    },
  });
  const calRun = await runCalendarTool({
    actor: p, band: "adult", args: { action: "list" }, callId: "call-4", run: {},
    deps: {
      openSession: (_c: CalendarCreds, a: LinkedAccountWire) => openCalendarSessionFor(p, a, "calendar_read", { deps: f.deps }),
      audit: (row) => { audits.push(row as unknown as Record<string, unknown>); },
    },
  });
  // Open each provider directly too, so the recorded adapter arguments are in scope for the sweep.
  await openMailSessionFor(p, google, "mail_read", { deps: f.deps });
  await openMailSessionFor(p, ms, "mail_read", { deps: f.deps });
  await openMailSessionFor(p, icloud, "mail_read", { deps: f.deps });
  await openCalendarSessionFor(p, icloud, "calendar_read", { deps: f.deps });

  // The recorded adapter arguments are deliberately not swept: a password session legitimately holds the app password.
  const haystack = [
    JSON.stringify(mailOutcome), JSON.stringify(calRun.outcome), JSON.stringify(audits),
    thrownStrings.join("\n"), logs.join(" "),
  ];
  for (const canary of CANARIES) {
    for (const text of haystack) expect(text).not.toContain(canary);
  }
  // The successful opens kept the right identities: the oauth rows carry an empty secret, the password row the app password.
  expect(f.imap.filter((c) => c.creds.secret === "")).toHaveLength(2);
  expect(f.imap.filter((c) => c.creds.secret === APP_CANARY)).toHaveLength(1);
});
