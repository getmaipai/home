// ACCT-OAUTH-01: the OAuth seam for linked accounts. This is the only file in the repo that imports openid-client; the store
// keeps whatever the seam hands it (a refresh token as the write-only secret, an access token in memory only). Errors crossing
// the seam are OAuthError with a kind, and the message is only the kind string: never provider text, never a token, never a URL.
import { and, eq } from "drizzle-orm";
import {
  ClientSecretPost,
  Configuration,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  customFetch,
  initiateDeviceAuthorization,
  pollDeviceAuthorizationGrant,
  randomPKCECodeVerifier,
  randomState,
  refreshTokenGrant,
  ResponseBodyError,
  tokenRevocation,
  type ServerMetadata,
} from "openid-client";
import { db } from "@/db";
import { linkedAccounts } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import { linkAccount, markExpired, replaceSecret, secretFor, type LinkedAccountVerb, type LinkedAccountWire } from "./store";

export type OAuthProvider = "google" | "microsoft";

/** The whole of what an OAuthError can say about itself. */
export type OAuthFailureKind = "not_configured" | "state_mismatch" | "expired" | "denied" | "timed_out" | "failed";

export class OAuthError extends Error {
  kind: OAuthFailureKind;
  constructor(kind: OAuthFailureKind) {
    super(kind);
    this.name = "OAuthError";
    this.kind = kind;
  }
}

/** Household secret settings keys a later slice registers as write-only secrets. Nothing ships values in the repo, so an
 * unconfigured household reads as no client id and every call refuses with not_configured. */
export const OAUTH_KEYS = {
  google_client_id: "integrations.google_client_id",
  google_client_secret: "integrations.google_client_secret",
  microsoft_client_id: "integrations.microsoft_client_id",
  microsoft_client_secret: "integrations.microsoft_client_secret",
  microsoft_tenant: "integrations.microsoft_tenant",
} as const;

export interface OAuthDeps {
  fetch?: typeof fetch;
  clientCreds?: (p: OAuthProvider) => { clientId: string; clientSecret: string; tenant?: string } | null;
  now?: () => number;
}

export interface OAuthGrant {
  provider: OAuthProvider;
  refreshToken: string;
  accessToken: string;
  expiresAt: string; // ISO
  scopes: string[];
}

const TENANT_PLACEHOLDER = "{tenantid}";
const DEFAULT_TENANT = "common";
const PENDING_TTL_MS = 10 * 60_000; // an authorization request is good for 10 minutes
const REFRESH_MARGIN_S = 60; // refresh once fewer than 60 seconds of access-token life are left
const FALLBACK_EXPIRES_IN_S = 3600;

function setting(key: string): string | undefined {
  const value = getHouseholdSettingValue(key);
  return typeof value === "string" && value !== "" ? value : undefined;
}

function nowMs(deps: OAuthDeps): number {
  return deps.now ? deps.now() : Date.now();
}

function fetcher(deps: OAuthDeps): typeof fetch {
  return deps.fetch ?? globalThis.fetch;
}

/** A provider's issuer: Google has one, Microsoft is per-tenant ("common" when the household named none). */
function issuerFor(provider: OAuthProvider, tenant: string): string {
  return provider === "google" ? "https://accounts.google.com" : `https://login.microsoftonline.com/${tenant}/v2.0`;
}

function credsFor(provider: OAuthProvider, deps: OAuthDeps): { clientId: string; clientSecret: string; tenant?: string } {
  const creds = deps.clientCreds ? deps.clientCreds(provider) : (() => {
    const clientId = provider === "google" ? setting(OAUTH_KEYS.google_client_id) : setting(OAUTH_KEYS.microsoft_client_id);
    const clientSecret = provider === "google" ? setting(OAUTH_KEYS.google_client_secret) : setting(OAUTH_KEYS.microsoft_client_secret);
    const tenant = provider === "microsoft" ? setting(OAUTH_KEYS.microsoft_tenant) : undefined;
    return clientId ? { clientId, clientSecret: clientSecret ?? "", ...(tenant ? { tenant } : {}) } : null;
  })();
  if (!creds || !creds.clientId) throw new OAuthError("not_configured");
  return creds;
}

/** Whether a discovery document describes the issuer we asked for. Microsoft answers for a specific tenant, or for "common",
 * with the tenant left as the literal {tenantid} template, so a template that fills in to the expected issuer also passes. */
export function resolveIssuer(docIssuer: string, expected: string, tenant: string): boolean {
  if (docIssuer === expected) return true;
  if (!docIssuer.includes(TENANT_PLACEHOLDER)) return false;
  return docIssuer.replaceAll(TENANT_PLACEHOLDER, tenant) === expected;
}

function fillTenant(value: string, tenant: string): string {
  return value.replaceAll(TENANT_PLACEHOLDER, tenant);
}

/** Reads the provider's own metadata and turns it into a Configuration. discovery() is not used because it rejects Microsoft's
 * placeholder issuer; here the document is checked first, then its issuer set to the concrete one and its endpoints filled in.
 * Nothing is cached: every call re-reads, so a test's fake fetch sees each request. */
async function loadConfig(provider: OAuthProvider, deps: OAuthDeps): Promise<Configuration> {
  const creds = credsFor(provider, deps);
  const tenant = provider === "microsoft" ? creds.tenant || DEFAULT_TENANT : DEFAULT_TENANT;
  const expected = issuerFor(provider, tenant);
  let doc: Record<string, unknown>;
  try {
    const response = await fetcher(deps)(`${expected}/.well-known/openid-configuration`);
    if (!response.ok) throw new OAuthError("failed");
    doc = (await response.json()) as Record<string, unknown>;
  } catch (err) {
    throw err instanceof OAuthError ? err : new OAuthError("failed");
  }
  if (!resolveIssuer(typeof doc.issuer === "string" ? doc.issuer : "", expected, tenant)) throw new OAuthError("failed");
  const metadata: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc)) {
    metadata[key] = typeof value === "string" ? fillTenant(value, tenant) : value;
  }
  metadata.issuer = expected;
  const config = new Configuration(metadata as unknown as ServerMetadata, creds.clientId, undefined, ClientSecretPost(creds.clientSecret));
  config[customFetch] = fetcher(deps);
  return config;
}

/** Maps anything thrown by openid-client to a kind, dropping the original: the caller sees only the kind. */
function toKind(err: unknown, invalidGrant: OAuthFailureKind): OAuthFailureKind {
  if (err instanceof OAuthError) return err.kind;
  const body = err as { error?: unknown; status?: number; response?: { status?: number } };
  if (err instanceof ResponseBodyError || body?.response?.status !== undefined || typeof body?.error === "string") {
    const status = body?.response?.status ?? body?.status;
    if (body?.error === "access_denied") return "denied";
    if (body?.error === "expired_token") return "expired";
    if (body?.error === "invalid_grant") return invalidGrant;
    if (status === 400 || status === 401) return invalidGrant;
    return "failed";
  }
  const name = (err as { name?: string })?.name;
  if (name === "AbortError" || name === "TimeoutError" || err instanceof TypeError) return "timed_out";
  const code = (err as { code?: string })?.code; // openid-client turns an aborted or timed-out request into these codes
  if (code === "OAUTH_ABORT" || code === "OAUTH_TIMEOUT") return "timed_out";
  return "failed";
}

interface PendingAuthorization {
  personId: string;
  provider: OAuthProvider;
  verifier: string;
  redirectUri: string;
  createdAt: number;
}

interface PendingDevice {
  personId: string;
  provider: OAuthProvider;
  device: Awaited<ReturnType<typeof initiateDeviceAuthorization>>;
  expiresAtMs: number;
}

/** In-memory only: the pending authorization requests (by state), the pending device flows (by handle), and the access tokens.
 * The refresh token always lives in the store, never here. */
const pendingAuthorizations = new Map<string, PendingAuthorization>();
const pendingDevices = new Map<string, PendingDevice>();
const accessTokens = new Map<string, { token: string; expiresAtMs: number }>();

function prunePending(now: number): void {
  for (const [state, record] of pendingAuthorizations) {
    if (now - record.createdAt > PENDING_TTL_MS) pendingAuthorizations.delete(state);
  }
}

/** Starts an authorization-code flow with PKCE: returns the URL to open and the state bound to the person who asked. */
export async function beginAuthorization(
  personId: string,
  provider: OAuthProvider,
  opts: { redirectUri: string; scopes: string[] },
  deps: OAuthDeps = {},
): Promise<{ url: string; state: string }> {
  const config = await loadConfig(provider, deps);
  const verifier = randomPKCECodeVerifier();
  const challenge = await calculatePKCECodeChallenge(verifier);
  const state = randomState();
  const parameters: Record<string, string> = {
    response_type: "code",
    client_id: credsFor(provider, deps).clientId,
    redirect_uri: opts.redirectUri,
    scope: opts.scopes.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(provider === "google" ? { access_type: "offline", prompt: "consent" } : {}),
  };
  prunePending(nowMs(deps));
  pendingAuthorizations.set(state, { personId, provider, verifier, redirectUri: opts.redirectUri, createdAt: nowMs(deps) });
  return { url: buildAuthorizationUrl(config, parameters).toString(), state };
}

/** Finishes it against the callback URL: the state must be this person's own, unexpired and unused. */
export async function completeAuthorization(personId: string, callbackUrl: string, deps: OAuthDeps = {}): Promise<OAuthGrant> {
  let params;
  try {
    params = new URL(callbackUrl).searchParams;
  } catch {
    throw new OAuthError("state_mismatch");
  }
  const state = params.get("state");
  if (!state) throw new OAuthError("state_mismatch");
  const pending = pendingAuthorizations.get(state);
  if (!pending) throw new OAuthError("state_mismatch");
  if (pending.personId !== personId) throw new OAuthError("state_mismatch"); // another person's state: theirs to use, still pending
  if (nowMs(deps) - pending.createdAt > PENDING_TTL_MS) {
    pendingAuthorizations.delete(state);
    throw new OAuthError("state_mismatch");
  }
  pendingAuthorizations.delete(state); // single use, whoever gets this far
  const error = params.get("error");
  if (error) throw new OAuthError(error === "access_denied" ? "denied" : "failed");
  const config = await loadConfig(pending.provider, deps);
  let tokens: Awaited<ReturnType<typeof authorizationCodeGrant>>;
  try {
    tokens = await authorizationCodeGrant(config, new URL(callbackUrl), { pkceCodeVerifier: pending.verifier, expectedState: state });
  } catch (err) {
    throw new OAuthError(toKind(err, "failed"));
  }
  return grantFromTokens(pending.provider, tokens, deps);
}

interface TokenResponseLike {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
}

function grantFromTokens(provider: OAuthProvider, tokens: TokenResponseLike, deps: OAuthDeps): OAuthGrant {
  const refreshToken = tokens.refresh_token;
  const accessToken = tokens.access_token;
  if (!refreshToken || !accessToken) throw new OAuthError("failed");
  const expiresIn = typeof tokens.expires_in === "number" && tokens.expires_in > 0 ? tokens.expires_in : FALLBACK_EXPIRES_IN_S;
  return {
    provider,
    refreshToken,
    accessToken,
    expiresAt: new Date(nowMs(deps) + expiresIn * 1000).toISOString(),
    scopes: tokens.scope ? tokens.scope.split(" ").filter(Boolean) : [],
  };
}

/** Starts a device code flow (Microsoft): the person types the user code in on another screen. */
export async function startDeviceFlow(
  personId: string,
  provider: OAuthProvider,
  opts: { scopes: string[] },
  deps: OAuthDeps = {},
): Promise<{ handle: string; userCode: string; verificationUri: string; expiresAt: string }> {
  const config = await loadConfig(provider, deps);
  let device: Awaited<ReturnType<typeof initiateDeviceAuthorization>>;
  try {
    device = await initiateDeviceAuthorization(config, { scope: opts.scopes.join(" ") });
  } catch (err) {
    throw new OAuthError(toKind(err, "failed"));
  }
  const expiresAtMs = nowMs(deps) + (device.expires_in ?? 300) * 1000;
  const handle = randomState();
  pendingDevices.set(handle, { personId, provider, device, expiresAtMs });
  return { handle, userCode: device.user_code, verificationUri: device.verification_uri, expiresAt: new Date(expiresAtMs).toISOString() };
}

/** One look at a device flow: pending stays pending, a refusal or an expiry consumes nothing but reports it. */
export async function pollDeviceFlow(personId: string, handle: string, deps: OAuthDeps = {}): Promise<OAuthGrant> {
  const pending = pendingDevices.get(handle);
  if (!pending || pending.personId !== personId) throw new OAuthError("state_mismatch");
  const config = await loadConfig(pending.provider, deps);
  let tokens: Awaited<ReturnType<typeof pollDeviceAuthorizationGrant>>;
  try {
    tokens = await pollDeviceAuthorizationGrant(config, pending.device, undefined, {
      signal: AbortSignal.timeout(Math.max(0, pending.expiresAtMs - nowMs(deps))),
    });
  } catch (err) {
    throw new OAuthError(toKind(err, "failed"));
  }
  pendingDevices.delete(handle);
  return grantFromTokens(pending.provider, tokens as TokenResponseLike, deps);
}

/** Stores a grant as a linked account: the refresh token becomes the write-only secret, the granted scopes come from the
 * provider, and the access token goes to the in-memory cache only, never to the row. */
export function linkFromGrant(
  personId: string,
  input: { provider: string; account: string; label?: string; verbs: LinkedAccountVerb[]; provenance: string },
  grant: OAuthGrant,
): LinkedAccountWire {
  const wire = linkAccount(personId, {
    provider: input.provider,
    account: input.account,
    ...(input.label === undefined ? {} : { label: input.label }),
    auth: "oauth",
    verbs: input.verbs,
    grantedScopes: grant.scopes,
    secret: grant.refreshToken,
    provenance: input.provenance,
  });
  accessTokens.set(wire.id, { token: grant.accessToken, expiresAtMs: Date.parse(grant.expiresAt) });
  return wire;
}

/** The provider an account belongs to, read from the actor's own row (the wire shape carries it, but this needs no decrypt). */
function providerOf(actor: { id: string }, accountId: string): string | null {
  const row = db.select({ provider: linkedAccounts.provider }).from(linkedAccounts)
    .where(and(eq(linkedAccounts.personId, actor.id), eq(linkedAccounts.id, accountId))).get();
  return row?.provider ?? null;
}

function asProvider(provider: string): OAuthProvider | null {
  return provider === "google" || provider === "microsoft" ? provider : null;
}

/** An access token ready to use: from the cache while more than 60 seconds of it remain, otherwise by refreshing the stored
 * refresh token. A provider refusal marks the account expired; a network problem says timed_out. */
export async function accessTokenFor(
  actor: { id: string },
  accountId: string,
  verb: LinkedAccountVerb,
  deps: OAuthDeps = {},
): Promise<string> {
  const cached = accessTokens.get(accountId);
  if (cached && cached.expiresAtMs - nowMs(deps) > REFRESH_MARGIN_S * 1000) return cached.token;
  const providerName = providerOf(actor, accountId);
  const provider = providerName ? asProvider(providerName) : null;
  if (!provider) throw new OAuthError("failed");
  let config: Configuration;
  try {
    config = await loadConfig(provider, deps);
  } catch (err) {
    throw err instanceof OAuthError ? err : new OAuthError(toKind(err, "failed"));
  }
  const refreshToken = secretFor(actor, accountId, verb);
  if (refreshToken === null) throw new OAuthError("expired");
  let tokens: Awaited<ReturnType<typeof refreshTokenGrant>>;
  try {
    tokens = await refreshTokenGrant(config, refreshToken);
  } catch (err) {
    const kind = toKind(err, "expired");
    if (kind === "expired") {
      markExpired(actor.id, accountId);
      accessTokens.delete(accountId);
    }
    throw new OAuthError(kind);
  }
  const grant = grantFromTokens(provider, tokens as TokenResponseLike, deps);
  accessTokens.set(accountId, { token: grant.accessToken, expiresAtMs: Date.parse(grant.expiresAt) });
  if (grant.refreshToken !== refreshToken) {
    db.transaction(() => { replaceSecret(actor.id, accountId, { secret: grant.refreshToken }); });
  }
  return grant.accessToken;
}

/** Revokes the refresh token at the provider before the caller drops the row. Google has a revocation endpoint; Microsoft does
 * not, and says so. Never throws: a failure is reported, not raised, and the cached access token is dropped either way. */
export async function revokeAtProvider(
  actor: { id: string },
  accountId: string,
  verb: LinkedAccountVerb,
  deps: OAuthDeps = {},
): Promise<"revoked" | "unsupported" | "failed"> {
  accessTokens.delete(accountId);
  try {
    const providerName = providerOf(actor, accountId);
    const provider = providerName ? asProvider(providerName) : null;
    if (!provider) return "failed";
    if (provider === "microsoft") return "unsupported"; // Microsoft offers no revocation endpoint
    const config = await loadConfig(provider, deps);
    const refreshToken = secretFor(actor, accountId, verb);
    if (refreshToken === null) return "failed";
    await tokenRevocation(config, refreshToken);
    return "revoked";
  } catch {
    return "failed";
  }
}
