// ACCT-OAUTH-01: the OAuth seam against a fake identity provider (a fetch function, no network). The canaries below are the
// tokens the fake hands out; none of them may reach a log line, an error message or a wire record.
import { beforeEach, expect, spyOn, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { listAccounts, secretFor } from "./store";
import {
  OAuthError,
  accessTokenFor,
  beginAuthorization,
  completeAuthorization,
  linkFromGrant,
  pollDeviceFlow,
  resolveIssuer,
  revokeAtProvider,
  startDeviceFlow,
  type OAuthDeps,
  type OAuthGrant,
  type OAuthProvider,
} from "./oauth";

const ACCESS_1 = "ACCESS-CANARY-1";
const ACCESS_2 = "ACCESS-CANARY-2";
const REFRESH_1 = "REFRESH-CANARY-1";
const REFRESH_2 = "REFRESH-CANARY-2";

const GOOGLE_TOKEN = "https://oauth2.example/token";
const GOOGLE_REVOKE = "https://oauth2.example/revoke";
const MS_DEVICECODE = "https://ms.example/devicecode";
const MS_TOKEN = "https://ms.example/token";

/** What the fake recorded, so a test can assert whether the token endpoint was reached at all. */
let calls: string[];

interface IdpOptions {
  googleIssuer?: string;
  microsoftIssuer?: string;
  refresh?: () => Response;
  device?: () => Response;
  revoke?: () => Response;
  deviceExpiresIn?: number;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** The fake identity provider: discovery documents for both providers, the token endpoint for three grant types, the Microsoft
 * device code endpoint and Google's revocation endpoint. */
function idp(options: IdpOptions = {}): typeof fetch {
  const googleDoc = {
    issuer: options.googleIssuer ?? "https://accounts.google.com",
    authorization_endpoint: "https://accounts.google.example/authorize",
    token_endpoint: GOOGLE_TOKEN,
    revocation_endpoint: GOOGLE_REVOKE,
    response_types_supported: ["code"],
  };
  const microsoftDoc = {
    issuer: options.microsoftIssuer ?? "https://login.microsoftonline.com/{tenantid}/v2.0",
    authorization_endpoint: "https://ms.example/authorize",
    token_endpoint: MS_TOKEN,
    device_authorization_endpoint: MS_DEVICECODE,
    response_types_supported: ["code"],
  };
  let devicePolls = 0;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : (input as Request).url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && url.startsWith("https://accounts.google.com/.well-known/")) return json(googleDoc);
    if (method === "GET" && url.includes("/.well-known/")) return json(microsoftDoc);
    if (method === "POST" && url === MS_DEVICECODE) {
      calls.push("devicecode");
      return json({ device_code: "DEVICE-CANARY-1", user_code: "USER-CANARY-1", verification_uri: "https://ms.example/codelanding", expires_in: options.deviceExpiresIn ?? 20, interval: 1 });
    }
    if (method === "POST" && url === GOOGLE_REVOKE) return (options.revoke ?? (() => json({})))();
    if (method === "POST" && (url === GOOGLE_TOKEN || url === MS_TOKEN)) {
      const form = new URLSearchParams(String(init?.body ?? ""));
      const grantType = form.get("grant_type");
      calls.push(`token:${grantType}`);
      if (grantType === "authorization_code") {
        return json({ access_token: ACCESS_1, refresh_token: REFRESH_1, expires_in: 3600, scope: "mail.read", token_type: "Bearer" });
      }
      if (grantType === "refresh_token") {
        return (options.refresh ?? (() => json({ access_token: ACCESS_2, refresh_token: REFRESH_2, expires_in: 3600, scope: "mail.read", token_type: "Bearer" })))();
      }
      if (grantType === "urn:ietf:params:oauth:grant-type:device_code") {
        devicePolls += 1;
        return (options.device ?? (() => (devicePolls === 1
          ? json({ error: "authorization_pending", error_description: "pending" }, 400)
          : json({ access_token: ACCESS_1, refresh_token: REFRESH_1, expires_in: 3600, scope: "user.read calendar.offline_access", token_type: "Bearer" }))))();
      }
      return json({ error: "unsupported_grant_type" }, 400);
    }
    return json({ error: "not_found" }, 404);
  }) as unknown as typeof fetch;
}

const CREDS = (p: OAuthProvider) => ({ clientId: `${p}-client-id`, clientSecret: `${p}-client-secret` });

function deps(over: OAuthDeps & { fetch: typeof fetch }): OAuthDeps {
  return { fetch: over.fetch, clientCreds: over.clientCreds ?? CREDS, ...(over.now ? { now: over.now } : {}) };
}

function person(): { id: string } {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning({ id: people.id }).get();
}

function grant(provider: OAuthProvider, accessToken: string, refreshToken: string, scopes: string[] = ["mail.read"]): OAuthGrant {
  return { provider, accessToken, refreshToken, expiresAt: new Date(Date.now() + 3600_000).toISOString(), scopes };
}

async function kind(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return "no error";
  } catch (err) {
    return err instanceof OAuthError ? err.kind : `other:${(err as Error)?.name ?? "?"}:${(err as Error)?.message ?? ""}`;
  }
}

// The migration for linked_accounts is created by the dispatcher; this mirrors store.test.ts so the file passes either way.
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

test("the state is bound to the person who began", async () => {
  const a = person();
  const b = person();
  const d = deps({ fetch: idp() });
  const begun = await beginAuthorization(a.id, "google", { redirectUri: "https://hub.example/callback", scopes: ["mail.read"] }, d);
  expect(begun.url).toContain("code_challenge=");
  expect(begun.url).toContain("access_type=offline");
  expect(begun.url).toContain("prompt=consent");
  const callback = `https://hub.example/callback?code=CODE-CANARY-1&state=${begun.state}`;
  expect(await kind(() => completeAuthorization(b.id, callback, d))).toBe("state_mismatch");
  const made = await completeAuthorization(a.id, callback, d); // still pending for its owner after another person's attempt
  expect(made.accessToken).toBe(ACCESS_1);
  expect(made.refreshToken).toBe(REFRESH_1);
  expect(made.scopes).toEqual(["mail.read"]);
  expect(await kind(() => completeAuthorization(a.id, callback, d))).toBe("state_mismatch"); // single use
});

test("a rotated refresh token is stored", async () => {
  const a = person();
  let clock = Date.now();
  const d = deps({ fetch: idp(), now: () => clock });
  const linked = linkFromGrant(a.id, { provider: "google", account: "sage@example.com", verbs: ["mail_read"], provenance: "Linked in Settings" }, grant("google", ACCESS_1, REFRESH_1));
  expect(secretFor(a, linked.id, "mail_read")).toBe(REFRESH_1);
  expect(await accessTokenFor(a, linked.id, "mail_read", d)).toBe(ACCESS_1); // still cached
  expect(calls).toEqual([]);
  clock += 3700_000; // the cached access token is past its margin
  expect(await accessTokenFor(a, linked.id, "mail_read", d)).toBe(ACCESS_2);
  expect(calls).toEqual(["token:refresh_token"]);
  expect(secretFor(a, linked.id, "mail_read")).toBe(REFRESH_2);
  clock += 120_000; // well inside the fresh token's life
  expect(await accessTokenFor(a, linked.id, "mail_read", d)).toBe(ACCESS_2);
  expect(calls).toEqual(["token:refresh_token"]); // no second token request
});

test("a provider refusal marks the account expired", async () => {
  const a = person();
  let clock = Date.now();
  const d = deps({ fetch: idp({ refresh: () => json({ error: "invalid_grant", error_description: "AADSTS70043" }, 400) }), now: () => clock });
  const linked = linkFromGrant(a.id, { provider: "google", account: "sage@example.com", verbs: ["mail_read"], provenance: "Linked in Settings" }, grant("google", ACCESS_1, REFRESH_1));
  clock += 3700_000;
  let refusal: unknown;
  try { await accessTokenFor(a, linked.id, "mail_read", d); } catch (err) { refusal = err; }
  expect(refusal).toBeInstanceOf(OAuthError);
  expect((refusal as OAuthError).kind).toBe("expired");
  expect((refusal as Error).message).toBe("expired"); // the message is only the kind, never the provider's text
  expect(listAccounts(a.id)[0]).toMatchObject({ id: linked.id, status: "expired" });
  expect(secretFor(a, linked.id, "mail_read")).toBeNull();
});

test("microsoft tenant issuer validates", async () => {
  const tenant = "contoso.onmicrosoft.com";
  const expected = `https://login.microsoftonline.com/${tenant}/v2.0`;
  expect(resolveIssuer("https://login.microsoftonline.com/{tenantid}/v2.0", expected, tenant)).toBe(true);
  expect(resolveIssuer(expected, expected, tenant)).toBe(true);
  expect(resolveIssuer("https://other.example.com/{tenantid}/v2.0", expected, tenant)).toBe(false);
  const bad = deps({ fetch: idp({ microsoftIssuer: "https://wrong.example.com/v2.0" }) });
  expect(await kind(() => startDeviceFlow(person().id, "microsoft", { scopes: ["user.read"] }, bad))).toBe("failed");
});

test("device code flow for microsoft", async () => {
  const a = person();
  const b = person();
  const d = deps({ fetch: idp() });
  const started = await startDeviceFlow(a.id, "microsoft", { scopes: ["user.read", "calendar.offline_access"] }, d);
  expect(started.userCode).toBe("USER-CANARY-1");
  expect(started.verificationUri).toBe("https://ms.example/codelanding");
  expect(started.expiresAt.length).toBeGreaterThan(0);
  expect(await kind(() => pollDeviceFlow(b.id, started.handle, d))).toBe("state_mismatch");
  const made = await pollDeviceFlow(a.id, started.handle, d); // first poll is answered pending, the second hands out the tokens
  expect(made.accessToken).toBe(ACCESS_1);
  expect(made.refreshToken).toBe(REFRESH_1);
  expect(made.scopes).toEqual(["user.read", "calendar.offline_access"]);
  const stuck = deps({ fetch: idp({ device: () => json({ error: "authorization_pending", error_description: "pending" }, 400), deviceExpiresIn: 1 }) });
  const stuckFlow = await startDeviceFlow(a.id, "microsoft", { scopes: ["user.read"] }, stuck);
  expect(await kind(() => pollDeviceFlow(a.id, stuckFlow.handle, stuck))).toBe("timed_out"); // pending that never resolves
  const refused = deps({ fetch: idp({ device: () => json({ error: "access_denied", error_description: "nope" }, 400) }) });
  const refusedFlow = await startDeviceFlow(a.id, "microsoft", { scopes: ["user.read"] }, refused);
  expect(await kind(() => pollDeviceFlow(a.id, refusedFlow.handle, refused))).toBe("denied");
});

test("not configured without a client id", async () => {
  const a = person();
  const d: OAuthDeps = { fetch: idp(), clientCreds: () => null };
  expect(await kind(() => beginAuthorization(a.id, "google", { redirectUri: "https://hub.example/callback", scopes: ["mail.read"] }, d))).toBe("not_configured");
});

test("revoke at the provider", async () => {
  const a = person();
  const google = deps({ fetch: idp() });
  const g = linkFromGrant(a.id, { provider: "google", account: "sage@example.com", verbs: ["mail_read"], provenance: "Linked in Settings" }, grant("google", ACCESS_1, REFRESH_1));
  expect(await revokeAtProvider(a, g.id, "mail_read", google)).toBe("revoked");
  const m = linkFromGrant(a.id, { provider: "microsoft", account: "sage@example.com", verbs: ["mail_read"], provenance: "Linked in Settings" }, grant("microsoft", ACCESS_1, REFRESH_1));
  expect(await revokeAtProvider(a, m.id, "mail_read", deps({ fetch: idp() }))).toBe("unsupported");
  const f = linkFromGrant(a.id, { provider: "google", account: "sage@example.com", verbs: ["mail_read"], provenance: "Linked in Settings" }, grant("google", ACCESS_1, REFRESH_1));
  const failing = deps({ fetch: idp({ revoke: () => json({ error: "server_error" }, 500) }) });
  expect(await revokeAtProvider(a, f.id, "mail_read", failing)).toBe("failed");
});

test("no token appears in a log or an error", async () => {
  const lines: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    spyOn(console, level).mockImplementation(((...args: unknown[]) => { lines.push(args.map(String).join(" ")); }) as typeof console.log));
  const jsonOf: string[] = []; // every value the seam handed back, serialized
  try {
    const a = person();
    const ok = deps({ fetch: idp() });
    const begun = await beginAuthorization(a.id, "google", { redirectUri: "https://hub.example/callback", scopes: ["mail.read"] }, ok);
    const done = await completeAuthorization(a.id, `https://hub.example/callback?code=CODE-CANARY-1&state=${begun.state}`, ok);
    expect(done.accessToken).toBe(ACCESS_1); // the grant holds the tokens; the wire record below must not
    const refused = deps({ fetch: idp({ refresh: () => json({ error: "invalid_grant" }, 400) }), now: () => Date.now() + 3700_000 });
    const r1 = linkFromGrant(a.id, { provider: "google", account: "sage@example.com", verbs: ["mail_read"], provenance: "Linked in Settings" }, grant("google", ACCESS_1, REFRESH_1));
    jsonOf.push(JSON.stringify(r1));
    try { await accessTokenFor(a, r1.id, "mail_read", refused); } catch (err) { lines.push(`${(err as Error).name} ${(err as Error).message}`); jsonOf.push(JSON.stringify(err)); }
    const deniedBegun = await beginAuthorization(a.id, "google", { redirectUri: "https://hub.example/callback", scopes: ["mail.read"] }, ok);
    lines.push(await kind(() => completeAuthorization(a.id, `https://hub.example/callback?error=access_denied&state=${deniedBegun.state}`, ok)));
    try { await beginAuthorization(a.id, "google", { redirectUri: "https://hub.example/callback", scopes: [] }, { fetch: idp(), clientCreds: () => null }); } catch (err) { lines.push((err as Error).message); }
    try { await pollDeviceFlow(person().id, "no-such-handle", ok); } catch (err) { lines.push((err as Error).message); }
    lines.push(await kind(() => startDeviceFlow(person().id, "microsoft", { scopes: ["user.read"] }, deps({ fetch: idp({ microsoftIssuer: "https://wrong.example.com/v2.0" }) }))));
    let clock = Date.now() + 3700_000;
    const dropped = deps({ fetch: idp({ refresh: () => { throw new TypeError("fetch failed"); } }), now: () => clock });
    const r2 = linkFromGrant(a.id, { provider: "google", account: "sage@example.com", verbs: ["mail_read"], provenance: "Linked in Settings" }, grant("google", ACCESS_1, REFRESH_1));
    clock += 3700_000;
    lines.push(await kind(() => accessTokenFor(a, r2.id, "mail_read", dropped)));
    lines.push(await revokeAtProvider(a, r2.id, "mail_read", ok));
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  const captured = [lines.join("\n"), ...jsonOf].join("\n");
  expect(captured).not.toContain("CANARY");
  expect(jsonOf.length).toBeGreaterThanOrEqual(2); // a wire record and a thrown error, both serialized
});
