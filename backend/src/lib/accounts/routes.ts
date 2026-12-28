// ACCT-UI-01a: the linked-account routes over the ACCT-STORE-01 store (./store). The secret goes in on link or replace and
// never comes back out of any route; the verifier is injected so tests (and later the IMAP adapter) decide whether a sign-in
// works, and its result never carries server text. Style follows the git-connections routes in src/routes/settings.ts.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { listAccounts, linkAccount, replaceSecret, setVerbs, revokeAccount, AccountStoreError, type LinkedAccountVerb } from "./store";
import { revokeAtProvider, type OAuthDeps } from "./oauth";
import { createLinkVerifier } from "./linkVerify";
import { speakerAgeBand } from "@/lib/ageBand";
import { mailRoleOverride, calendarRoleOverride } from "@/lib/turnMachine/toolGates";
import { INTEGRATION_ORDER, readinessRows, type ReadyInput } from "./integrationReady";
import { dataDir } from "@/lib/paths";
import { deleteMailIndex } from "./mailIndex";
import { deleteLocalRules } from "./mailRulesStore";
import { mailAllowed } from "./mailTool";
import { openMailSessionFor } from "./sessions";
import { secretFor } from "./store";
import type { MailSession } from "./mailSession";
export { reportAccountFailure } from "./accountFailure";

/** Whether a provider accepts these credentials, checked before anything is stored. The result is yes/no only: no server text
 * rides back, so a provider's own error string can never reach a person unreviewed. */
export interface AccountVerifier {
  verify(input: { provider: string; account: string; secret: string }): Promise<{ ok: true } | { ok: false }>;
}

// The default is the real verifier (./linkVerify): it proves a sign-in by opening and closing one IMAP session.
const defaultVerifier: AccountVerifier = createLinkVerifier();
let verifier: AccountVerifier = defaultVerifier;

/** Installs a verifier for tests, or restores the real default with null. */
export function setAccountVerifierForTests(v: AccountVerifier | null): void {
  verifier = v ?? defaultVerifier;
}

// OAUTH-ROUTES-01: the seam's dependencies (fake fetch and client credentials in tests, nothing in production). Held here so
// both this file's disconnect route and ./oauthRoutes share one injected seam; null restores the real defaults.
let oauthDeps: OAuthDeps | undefined;

/** Installs the OAuth seam's deps for tests, or restores the real defaults with null. */
export function setOAuthDepsForTests(d: OAuthDeps | null): void {
  oauthDeps = d ?? undefined;
}

/** The deps every OAuth call runs with: whatever the tests installed, otherwise the real provider calls. */
export function oauthDepsInUse(): OAuthDeps {
  return oauthDeps ?? {};
}

const VerbSchema = z.enum(["mail_read", "mail_send", "calendar_read", "calendar_write", "contacts_read", "contacts_write"]);
const ProviderSchema = z.enum(["icloud", "fastmail", "imap", "other"]);

// An iCloud app-specific password is exactly four groups of four lowercase letters; anything shaped like a normal password is
// refused before the network is touched, with the copy that says which field is wrong.
const ICLOUD_SECRET = /^[a-z]{4}-[a-z]{4}-[a-z]{4}-[a-z]{4}$/;
const ICLOUD_HINT = "Use an app-specific password from your Apple Account page (four groups of four letters), not your Apple password.";
const VERIFY_FAILED = "The sign-in did not work. Check the address and the app password, then try again.";

/** The per-provider secret check that happens BEFORE the verifier: iCloud wants the app-password shape, imap takes any
 * non-empty secret (zod already enforces non-empty). Null means the shape is acceptable. */
function secretShapeRefusal(provider: string, secret: string): string | null {
  if (provider === "icloud" && !ICLOUD_SECRET.test(secret)) return ICLOUD_HINT;
  return null;
}

const LinkedAccountSchema = z.object({
  id: z.string(), person_id: z.string(), provider: z.string(), account: z.string(), label: z.string().optional(),
  auth: z.enum(["password", "oauth"]), verbs: z.array(VerbSchema), granted_scopes: z.array(z.string()),
  status: z.enum(["active", "failing", "expired", "revoked"]),
  expires_at: z.string().nullable(), last_checked_at: z.string().nullable(), provenance: z.string(), hlc: z.string(),
});

const LinkInputSchema = z.object({
  provider: ProviderSchema, account: z.string().min(1), label: z.string().optional(), secret: z.string().min(1),
  verbs: z.array(VerbSchema).default(["mail_read"]),
});
const ReplaceInputSchema = z.object({ secret: z.string().min(1) });
// At least one verb and no repeats are refused here with words that say what to do next; the store checks them again.
const PatchInputSchema = z.object({ verbs: z.array(VerbSchema).min(1, "Choose at least one permission, like read mail.") });
const idParam = z.object({ id: z.string().min(1) });

export const accountsRoutes = apiRouter();

accountsRoutes.openapi(createRoute({
  method: "get", path: "/", tags: ["Accounts"],
  summary: "List the signed-in person's linked accounts (never a secret)",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ accounts: z.array(LinkedAccountSchema) }) } }, description: "The person's linked accounts." }, ...errorResponses({ 401: "Not signed in" }) },
}), (c) => c.json({ accounts: listAccounts(c.get("person").id) }, 200));

const ReadinessRowSchema = z.object({
  kind: z.enum(INTEGRATION_ORDER),
  state: z.enum(["READY", "NOT_SET_UP", "NEEDS_RECONNECT", "NOT_AVAILABLE_FOR_YOU"]), words: z.string(),
});

accountsRoutes.openapi(createRoute({
  method: "get", path: "/readiness", tags: ["Accounts"],
  summary: "One readiness row per integration for the signed-in person, in the fixed order",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ rows: z.array(ReadinessRowSchema) }) } }, description: "Every integration's state and fixed words for this person." }, ...errorResponses({ 401: "Not signed in" }) },
}), (c) => {
  const person = c.get("person");
  const input: ReadyInput = {
    actor: { id: person.id, role: person.role }, band: speakerAgeBand(person, new Date()),
    surface: "chat", surfaceClass: "written", spoken: false, bare: false,
  };
  const rows = readinessRows(input, { mailRoleAllowed: mailRoleOverride, calendarRoleAllowed: calendarRoleOverride });
  return c.json({ rows: rows.map((r) => ({ kind: r.kind, state: r.state, words: r.words })) }, 200);
});

accountsRoutes.openapi(createRoute({
  method: "post", path: "/", tags: ["Accounts"],
  summary: "Link an account. The secret is verified first, stored encrypted and never returned.",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: LinkInputSchema } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ account: LinkedAccountSchema }) } }, description: "The new account." },
    ...errorResponses({ 400: "The secret's shape or the sign-in failed", 401: "Not signed in" }) },
}), async (c) => {
  const body = c.req.valid("json");
  const refusal = secretShapeRefusal(body.provider, body.secret);
  if (refusal) return c.json({ error: refusal }, 400);
  // Verify FIRST: a refused sign-in stores nothing, so a typo costs the person nothing.
  const checked = await verifier.verify({ provider: body.provider, account: body.account, secret: body.secret });
  if (!checked.ok) return c.json({ error: VERIFY_FAILED }, 400);
  try {
    const account = linkAccount(c.get("person").id, {
      provider: body.provider, account: body.account, ...(body.label === undefined ? {} : { label: body.label }),
      auth: "password", verbs: body.verbs as LinkedAccountVerb[], secret: body.secret, provenance: "user",
    });
    return c.json({ account }, 200);
  } catch (e) {
    return c.json({ error: e instanceof AccountStoreError ? e.message : "The account could not be linked. Check the details and try again." }, 400);
  }
});

accountsRoutes.openapi(createRoute({
  method: "post", path: "/{id}/replace", tags: ["Accounts"],
  summary: "Replace a live account's secret. The new secret is verified against the row's provider and account first; on a failed verify the old secret stays.",
  middleware: [requireAuth] as const,
  request: { params: idParam, body: { content: { "application/json": { schema: ReplaceInputSchema } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ account: LinkedAccountSchema }) } }, description: "The account with its new secret." },
    ...errorResponses({ 400: "The sign-in failed; the old secret stays", 401: "Not signed in", 404: "No such account" }) },
}), async (c) => {
  const { id } = c.req.valid("param");
  const { secret } = c.req.valid("json");
  const actorId = c.get("person").id;
  const row = listAccounts(actorId).find((a) => a.id === id);
  if (!row || row.status === "revoked") return c.json({ error: "No such account. Reload the list and try again." }, 404);
  const refusal = secretShapeRefusal(row.provider, secret);
  if (refusal) return c.json({ error: refusal }, 400);
  const checked = await verifier.verify({ provider: row.provider, account: row.account, secret });
  if (!checked.ok) return c.json({ error: VERIFY_FAILED }, 400);
  const replaced = replaceSecret(actorId, id, { secret });
  if (!replaced) return c.json({ error: "No such account. Reload the list and try again." }, 404);
  return c.json({ account: replaced }, 200);
});

accountsRoutes.openapi(createRoute({
  method: "patch", path: "/{id}", tags: ["Accounts"],
  summary: "Change what Home may do with a linked account. Only the owner's own password row can change; the secret never comes back.",
  middleware: [requireAuth] as const,
  request: { params: idParam, body: { content: { "application/json": { schema: PatchInputSchema } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ account: LinkedAccountSchema }) } }, description: "The account with its new permissions." },
    ...errorResponses({ 400: "The permission list was empty or repeated a verb", 401: "Not signed in", 404: "No such account" }) },
}), async (c) => {
  const { id } = c.req.valid("param");
  const { verbs } = c.req.valid("json");
  const actorId = c.get("person").id;
  try {
    const updated = setVerbs(actorId, id, verbs as LinkedAccountVerb[]);
    if (!updated) return c.json({ error: "No such account. Reload the list and try again." }, 404);
    if (!updated.verbs.includes("mail_read")) deleteMailIndex({ dataDir, personId: actorId, accountId: id });
    return c.json({ account: updated }, 200);
  } catch (e) {
    return c.json({ error: e instanceof AccountStoreError ? e.message : "The permissions could not be saved. Check the list and try again." }, 400);
  }
});

accountsRoutes.openapi(createRoute({
  method: "delete", path: "/{id}", tags: ["Accounts"],
  summary: "Disconnect one of the signed-in person's accounts and wipe its secret",
  middleware: [requireAuth] as const,
  request: { params: idParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true), note: z.string().optional() }) } }, description: "Disconnected. For an OAuth account, note says what happened at the provider." },
    ...errorResponses({ 401: "Not signed in", 404: "No such account" }) },
}), async (c) => {
  const actorId = c.get("person").id;
  const id = c.req.valid("param").id;
  const row = listAccounts(actorId).find((a) => a.id === id);
  // Revoke at the provider BEFORE the row is wiped: revokeAccount clears the secret, and the refresh token is what the call needs.
  const verb = row && row.auth === "oauth" ? row.verbs[0] : undefined;
  const outcome = verb ? await revokeAtProvider({ id: actorId }, id, verb, oauthDepsInUse()) : undefined;
  if (!revokeAccount(actorId, id)) return c.json({ error: "No such account. Reload the list and try again." }, 404);
  deleteMailIndex({ dataDir, personId: actorId, accountId: id });
  deleteLocalRules(actorId, id);
  return c.json({ success: true as const, ...(outcome ? { note: revokeNote(outcome) } : {}) }, 200);
});

/** Plain words for what revoking at the provider did, so the Settings page can say whether the person still has to click
 * anything on the provider's own site. */
function revokeNote(outcome: "revoked" | "unsupported" | "failed"): string {
  if (outcome === "revoked") return "Access was removed at the provider.";
  if (outcome === "unsupported") return "Microsoft has no remove button we can press. Remove MaiPai at account.microsoft.com under Apps and services.";
  return "We could not reach the provider. Remove MaiPai from the provider's account page to be sure.";
}

// MAIL-CARD-01: "View in Home" on an email card. The text goes to the account's owner only, never through the model.
type OpenViewSession = typeof openMailSessionFor;
let openViewSession: OpenViewSession = openMailSessionFor;
export function setMailViewSessionForTests(open: OpenViewSession | null): void {
  openViewSession = open ?? openMailSessionFor;
}

accountsRoutes.openapi(createRoute({
  method: "get", path: "/{id}/mail-message", tags: ["Accounts"],
  summary: "The text of one message in the signed-in person's own mail account",
  middleware: [requireAuth] as const,
  request: { params: idParam, query: z.object({ message_id: z.string().min(1).max(200) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ text: z.string(), truncated: z.boolean() }) } }, description: "The message text." },
    ...errorResponses({ 401: "Not signed in", 404: "No such message", 502: "The mail server could not be read" }) },
}), async (c) => {
  const person = c.get("person");
  const account = listAccounts(person.id).find((a) => a.id === c.req.valid("param").id && a.status === "active" && a.verbs.includes("mail_read"));
  const gate = { actor: { id: person.id, role: person.role }, band: speakerAgeBand(person, new Date()), surfaceClass: "written" as const, spoken: false, bare: false };
  const secret = account && mailAllowed(gate) ? secretFor(person, account.id, "mail_read") : null;
  if (!account || secret === null) return c.json({ error: "That message is not available. Ask about it again in chat." }, 404);
  let session: MailSession | undefined;
  try {
    session = await openViewSession(person, account, "mail_read");
    const page = await session.read(c.req.valid("query").message_id, { maxBytes: 100_000 });
    c.header("Cache-Control", "no-store");
    return c.json({ text: page.text, truncated: page.truncated }, 200);
  } catch {
    return c.json({ error: "The message could not be read just now. Try again in a minute." }, 502);
  } finally {
    await session?.close().catch(() => {});
  }
});
