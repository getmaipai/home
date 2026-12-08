// OAUTH-ROUTES-01: the routes in front of the OAuth seam (./oauth) for a browser link. Two flows: the authorization-code
// redirect (POST /start, GET /callback) and Microsoft's device code pair (POST /device/start, POST /device/poll). What the
// person asked for (account, label, verbs) is remembered in memory under the state or handle the seam hands back, because the
// callback arrives with nothing but the provider's query string. No token, code or client secret ever goes into a response,
// an error or a log line: the copy here is plain words per OAuthError kind, never provider text.
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { GOOGLE_REST_SCOPES, googleRestScopes } from "./googleRest";
import { graphScopes } from "./graphMail";
import { graphCalendarScopes } from "./graphCal";
import { graphContactsScopes } from "./graphContacts";
import {
  beginAuthorization,
  completeAuthorization,
  linkFromGrant,
  pollDeviceFlow,
  startDeviceFlow,
  OAuthError,
  type OAuthFailureKind,
  type OAuthProvider,
} from "./oauth";
import { oauthDepsInUse } from "./routes";
import type { LinkedAccountVerb } from "./store";

const VerbSchema = z.enum(["mail_read", "mail_send", "calendar_read", "calendar_write", "contacts_read", "contacts_write"]);

const StartSchema = z.object({
  provider: z.enum(["google", "microsoft"]), account: z.string().min(1), label: z.string().optional(),
  verbs: z.array(VerbSchema).default(["mail_read"]),
});
const DeviceStartSchema = z.object({
  account: z.string().min(1), label: z.string().optional(), verbs: z.array(VerbSchema).default(["mail_read"]),
});
const DevicePollSchema = z.object({ handle: z.string().min(1) });
const CallbackQuerySchema = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() });

/* The store's wire record, spelled out here because ./routes keeps its own copy private. */
const AccountWireSchema = z.object({
  id: z.string(), person_id: z.string(), provider: z.string(), account: z.string(), label: z.string().optional(),
  auth: z.enum(["password", "oauth"]), verbs: z.array(VerbSchema), granted_scopes: z.array(z.string()),
  status: z.enum(["active", "failing", "expired", "revoked"]),
  expires_at: z.string().nullable(), last_checked_at: z.string().nullable(), provenance: z.string(), hlc: z.string(),
});
const NotConfiguredSchema = z.object({ error: z.string(), code: z.literal("not_configured") });

/** A remembered link or device flow is only good for 10 minutes, the same window the seam gives its own pending requests. */
const PENDING_TTL_MS = 10 * 60_000;

interface PendingLink {
  personId: string; provider: OAuthProvider; account: string; label?: string;
  verbs: LinkedAccountVerb[]; redirectUri: string; createdAt: number;
}
interface PendingDevice { personId: string; account: string; label?: string; verbs: LinkedAccountVerb[]; createdAt: number }

/** In memory only: what the person asked for, keyed by the seam's state (redirect flow) or handle (device flow). */
const links = new Map<string, PendingLink>();
const devices = new Map<string, PendingDevice>();

function prune(map: Map<string, { createdAt: number }>): void {
  const now = Date.now();
  for (const [key, value] of map) {
    if (now - value.createdAt > PENDING_TTL_MS) map.delete(key);
  }
}

/** This request's own origin: the proxy's forwarded pair when it sent one, otherwise whatever URL Hono was handed. */
function originOf(c: Context): string {
  const proto = c.req.header("x-forwarded-proto");
  const host = c.req.header("x-forwarded-host");
  return proto && host ? `${proto}://${host}` : new URL(c.req.url).origin;
}

const wantsMail = (verbs: LinkedAccountVerb[]): boolean => verbs.includes("mail_read") || verbs.includes("mail_send");
const wantsCalendar = (verbs: LinkedAccountVerb[]): boolean => verbs.includes("calendar_read") || verbs.includes("calendar_write");
const wantsContacts = (verbs: LinkedAccountVerb[]): boolean => verbs.includes("contacts_read") || verbs.includes("contacts_write");

/** CardDAV rides as its own Google scope whenever the contacts verb is on. */
const GOOGLE_CARDDAV_SCOPE = "https://www.googleapis.com/auth/carddav";

/** Google's narrow scopes: new links ask for the read/send/compose and readonly/events scopes instead of the broad
 * https://mail.google.com/ and .../auth/calendar, so a stolen token cannot delete mail. Any mail verb includes
 * gmail.readonly even when only mail_send is on, because the session router in sessions.ts picks the REST adapter by
 * gmail.readonly; the same holds for calendar.readonly. With no mail, calendar or contacts verb the default stays mail,
 * as the narrow read scope. Accounts linked earlier keep their broad grants and the IMAP and CalDAV adapters, since
 * routing is by granted_scopes in sessions.ts. Order: mail scopes, calendar scopes, carddav, contacts; each named once. */
export function googleScopes(verbs: LinkedAccountVerb[]): string[] {
  const scopes: string[] = [];
  const rest = googleRestScopes(verbs);
  const mail = rest.filter((s) => s.includes("/gmail."));
  const calendar = rest.filter((s) => s.includes("/calendar."));
  // The read scope leads each service even when only a write verb is on; the session router picks the REST adapter by it.
  if (wantsMail(verbs) || !(wantsCalendar(verbs) || wantsContacts(verbs))) scopes.push(GOOGLE_REST_SCOPES.gmailReadonly, ...mail);
  if (wantsCalendar(verbs)) scopes.push(GOOGLE_REST_SCOPES.calendarReadonly, ...calendar);
  if (wantsContacts(verbs)) scopes.push(GOOGLE_CARDDAV_SCOPE);
  // The write verb needs the full contacts scope; read-only stays with carddav alone. Each scope named once.
  if (verbs.includes("contacts_write")) scopes.push("https://www.googleapis.com/auth/contacts");
  return [...new Set(scopes)];
}

/** Graph's scopes: the mail list plus, when a calendar verb is on, the calendar list, plus the contacts list when
 * a contacts verb is on (Contacts.ReadWrite added when contacts_write is on); each scope named once (offline_access included once). */
export function microsoftScopes(verbs: LinkedAccountVerb[]): string[] {
  const scopes = [...graphScopes(verbs)];
  if (wantsCalendar(verbs)) scopes.push(...graphCalendarScopes(verbs.includes("calendar_write")));
  if (wantsContacts(verbs)) scopes.push(...graphContactsScopes(verbs.includes("contacts_write")));
  return [...new Set(scopes)];
}

/** Plain words per kind. Provider text never crosses the seam, so every message here is ours. */
export function oauthMessage(kind: OAuthFailureKind, provider: OAuthProvider): string {
  const name = provider === "google" ? "Google" : "Microsoft";
  if (kind === "not_configured") return `Sign-in with ${name} is not set up for this household yet. Ask an admin to add the client ID and secret in Settings, Integrations.`;
  if (kind === "state_mismatch") return BELONGS_OR_EXPIRED;
  if (kind === "denied") return "The sign-in was cancelled. Nothing was linked.";
  if (kind === "expired") return `That sign-in link expired. Start linking with ${name} again from Settings, Account, Connected accounts.`;
  if (kind === "timed_out") return `${name} took too long to answer. Try again.`;
  return "The provider did not answer as expected. Try again in a minute.";
}

const BELONGS_OR_EXPIRED = "That sign-in link does not belong to you or has expired. Start again from Settings, Account, Connected accounts.";

/** Answers a thrown OAuthError: 409 for a household with no client, 400 for everything else, and never anything but our own copy. */
function refuseOAuth(c: Context, err: unknown, provider: OAuthProvider) {
  const kind: OAuthFailureKind = err instanceof OAuthError ? err.kind : "failed";
  if (kind === "not_configured") return c.json({ error: oauthMessage(kind, provider), code: "not_configured" as const }, 409);
  return c.json({ error: oauthMessage(kind, provider) }, 400);
}

const LINKED_PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Account linked</title></head>' +
  "<body><p>Account linked. You can close this tab and go back to MaiPai.</p></body></html>";

export const oauthRoutes = apiRouter();

oauthRoutes.openapi(createRoute({
  method: "post", path: "/start", tags: ["Accounts"],
  summary: "Begin an OAuth link: the provider's sign-in URL and the state bound to this person",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: StartSchema } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ url: z.string(), state: z.string() }) } }, description: "Open the URL; the provider redirects back to /callback." },
    ...errorResponses({ 400: "Bad request", 401: "Not signed in" }),
    409: { content: { "application/json": { schema: NotConfiguredSchema } }, description: "This household has no client ID for that provider." },
  },
}), async (c) => {
  const body = c.req.valid("json");
  const actorId = c.get("person").id;
  prune(links);
  prune(devices);
  const redirectUri = `${originOf(c)}/api/accounts/oauth/callback`;
  const scopes = body.provider === "google" ? googleScopes(body.verbs) : microsoftScopes(body.verbs);
  try {
    const begun = await beginAuthorization(actorId, body.provider, { redirectUri, scopes }, oauthDepsInUse());
    links.set(begun.state, {
      personId: actorId, provider: body.provider, account: body.account,
      ...(body.label === undefined ? {} : { label: body.label }),
      verbs: body.verbs, redirectUri, createdAt: Date.now(),
    });
    return c.json({ url: begun.url, state: begun.state }, 200);
  } catch (err) {
    return refuseOAuth(c, err, body.provider);
  }
});

oauthRoutes.openapi(createRoute({
  method: "get", path: "/callback", tags: ["Accounts"],
  summary: "Where the provider sends the person back: finishes the link and answers with a small page",
  middleware: [requireAuth] as const,
  request: { query: CallbackQuerySchema },
  responses: {
    200: { content: { "text/html": { schema: z.string() } }, description: "A page saying the account is linked; it holds no token, code or state." },
    ...errorResponses({ 400: "The sign-in failed or the state is not this person's", 401: "Not signed in" }),
    409: { content: { "application/json": { schema: NotConfiguredSchema } }, description: "This household gained no client ID since /start." },
  },
}), async (c) => {
  const query = c.req.valid("query");
  const actorId = c.get("person").id;
  const link = query.state ? links.get(query.state) : undefined;
  // Somebody else's state stays in the map, still theirs to finish; only their own links get consumed.
  if (!link || link.personId !== actorId) return c.json({ error: BELONGS_OR_EXPIRED }, 400);
  try {
    const search = new URL(c.req.url).search;
    const grant = await completeAuthorization(actorId, `${link.redirectUri}${search}`, oauthDepsInUse());
    const wire = linkFromGrant(actorId, {
      provider: link.provider, account: link.account,
      ...(link.label === undefined ? {} : { label: link.label }),
      verbs: link.verbs, provenance: "user",
    }, grant);
    links.delete(query.state!);
    return c.html(LINKED_PAGE, 200);
  } catch (err) {
    return refuseOAuth(c, err, link.provider);
  }
});

oauthRoutes.openapi(createRoute({
  method: "post", path: "/device/start", tags: ["Accounts"],
  summary: "Start a Microsoft device-code link: the person types the code in on another screen",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: DeviceStartSchema } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ handle: z.string(), userCode: z.string(), verificationUri: z.string(), expiresAt: z.string() }) } }, description: "Show the code; poll /device/poll with the handle." },
    ...errorResponses({ 400: "Bad request", 401: "Not signed in" }),
    409: { content: { "application/json": { schema: NotConfiguredSchema } }, description: "This household has no Microsoft client ID." },
  },
}), async (c) => {
  const body = c.req.valid("json");
  const actorId = c.get("person").id;
  prune(links);
  prune(devices);
  try {
    const started = await startDeviceFlow(actorId, "microsoft", { scopes: microsoftScopes(body.verbs) }, oauthDepsInUse());
    devices.set(started.handle, {
      personId: actorId, account: body.account,
      ...(body.label === undefined ? {} : { label: body.label }),
      verbs: body.verbs, createdAt: Date.now(),
    });
    return c.json({ handle: started.handle, userCode: started.userCode, verificationUri: started.verificationUri, expiresAt: started.expiresAt }, 200);
  } catch (err) {
    return refuseOAuth(c, err, "microsoft");
  }
});

oauthRoutes.openapi(createRoute({
  method: "post", path: "/device/poll", tags: ["Accounts"],
  summary: "One look at a device-code link: pending stays pending, tokens link the account",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: DevicePollSchema } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ status: z.enum(["pending", "linked"]), account: AccountWireSchema.optional() }) } }, description: "Still waiting, or the account is linked." },
    ...errorResponses({ 400: "The handle is not this person's, or the provider refused", 401: "Not signed in" }),
    409: { content: { "application/json": { schema: NotConfiguredSchema } }, description: "This household has no Microsoft client ID." },
  },
}), async (c) => {
  const { handle } = c.req.valid("json");
  const actorId = c.get("person").id;
  const pending = devices.get(handle);
  if (!pending || pending.personId !== actorId) return c.json({ error: BELONGS_OR_EXPIRED }, 400);
  try {
    const grant = await pollDeviceFlow(actorId, handle, oauthDepsInUse());
    const wire = linkFromGrant(actorId, {
      provider: "microsoft", account: pending.account,
      ...(pending.label === undefined ? {} : { label: pending.label }),
      verbs: pending.verbs, provenance: "user",
    }, grant);
    devices.delete(handle);
    return c.json({ status: "linked" as const, account: wire }, 200);
  } catch (err) {
    // A still-pending flow keeps its handle so the page can poll again; a refusal or an expiry ends it.
    if (err instanceof OAuthError && err.kind === "timed_out") return c.json({ status: "pending" as const }, 200);
    if (err instanceof OAuthError && (err.kind === "denied" || err.kind === "expired")) devices.delete(handle);
    return refuseOAuth(c, err, "microsoft");
  }
});
