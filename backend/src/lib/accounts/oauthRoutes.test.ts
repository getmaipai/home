// OAUTH-ROUTES-01: the OAuth link routes over the seam (./oauth), driven against the same fake identity provider as
// oauth.test.ts. The canaries below are the tokens that fake hands out; none of them may show up in a response body or a log
// line. Style follows routes.test.ts (person/cookie helpers, both routers mounted on one test app).
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { OpenAPIHono } from "@hono/zod-openapi";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, people, sessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { listAccounts, secretFor } from "./store";
import { linkFromGrant, type OAuthDeps, type OAuthGrant, type OAuthProvider } from "./oauth";
import { accountsRoutes, setOAuthDepsForTests } from "./routes";
import { oauthRoutes } from "./oauthRoutes";
import { resetDb } from "../../../tests/reset-db";
import type { PersonRow } from "@/types";

const ACCESS_1 = "ACCESS-CANARY-1";
const REFRESH_1 = "REFRESH-CANARY-1";
const DEVICE_CODE = "DEVICE-CANARY-1";
const CANARIES = [ACCESS_1, REFRESH_1, DEVICE_CODE];

const GOOGLE_REVOKE = "https://oauth2.example/revoke";
const MS_DEVICECODE = "https://ms.example/devicecode";
const MS_TOKEN = "https://ms.example/token";

/** What the fake recorded, so a test can assert whether the revocation endpoint was reached at all. */
let calls: string[];

interface IdpOptions {
  revoke?: () => Response;
  device?: () => Response;
  deviceExpiresIn?: number;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** The fake identity provider, copied from oauth.test.ts: discovery for both providers, the token endpoint for three grant
 * types, the Microsoft device-code endpoint and Google's revocation endpoint. */
function idp(options: IdpOptions = {}): typeof fetch {
  const googleDoc = {
    issuer: "https://accounts.google.com",
    authorization_endpoint: "https://accounts.google.example/authorize",
    token_endpoint: "https://oauth2.example/token",
    revocation_endpoint: GOOGLE_REVOKE,
    response_types_supported: ["code"],
  };
  const microsoftDoc = {
    issuer: "https://login.microsoftonline.com/{tenantid}/v2.0",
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
      return json({
        device_code: DEVICE_CODE, user_code: "USER-CANARY-1", verification_uri: "https://ms.example/codelanding",
        expires_in: options.deviceExpiresIn ?? 20, interval: 1,
      });
    }
    if (method === "POST" && url === GOOGLE_REVOKE) {
      calls.push("revoke");
      return (options.revoke ?? (() => json({})))();
    }
    if (method === "POST" && url === MS_TOKEN) {
      const form = new URLSearchParams(String(init?.body ?? ""));
      const grantType = form.get("grant_type");
      calls.push(`token:${grantType}`);
      if (grantType === "urn:ietf:params:oauth:grant-type:device_code") {
        devicePolls += 1;
        return (options.device ?? (() => (devicePolls === 1
          ? json({ error: "authorization_pending", error_description: "pending" }, 400)
          : json({ access_token: ACCESS_1, refresh_token: REFRESH_1, expires_in: 3600, scope: "user.read calendar.offline_access", token_type: "Bearer" }))))();
      }
      return json({ error: "unsupported_grant_type" }, 400);
    }
    if (method === "POST" && url === "https://oauth2.example/token") {
      const form = new URLSearchParams(String(init?.body ?? ""));
      calls.push(`token:${form.get("grant_type")}`);
      if (form.get("grant_type") === "authorization_code") {
        return json({ access_token: ACCESS_1, refresh_token: REFRESH_1, expires_in: 3600, scope: "mail.read", token_type: "Bearer" });
      }
      return json({ access_token: ACCESS_1, refresh_token: REFRESH_1, expires_in: 3600, scope: "mail.read", token_type: "Bearer" });
    }
    return json({ error: "not_found" }, 404);
  }) as unknown as typeof fetch;
}

const CREDS = (p: OAuthProvider) => ({ clientId: `${p}-client-id`, clientSecret: `${p}-client-secret` });
const DEPS: OAuthDeps = { fetch: idp(), clientCreds: CREDS };

const app = new OpenAPIHono();
app.route("/api/accounts/oauth", oauthRoutes);
app.route("/api/accounts", accountsRoutes);

function person(): PersonRow {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Sage", role: "owner", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}

const cookieCache = new Map<string, Record<string, string>>();
function cookie(p: PersonRow) {
  const hit = cookieCache.get(p.id);
  if (hit) return hit;
  const token = `session-${p.id}`;
  const at = new Date().toISOString();
  db.insert(sessions).values({ id: `sess-${p.id}`, personId: p.id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: at }).run();
  const headers = { "content-type": "application/json", cookie: `session=${token}` };
  cookieCache.set(p.id, headers);
  return headers;
}

const oauthUrl = (path: string) => `http://localhost/api/accounts/oauth${path}`;
const storeUrl = (path: string) => `http://localhost/api/accounts${path}`;
const post = (path: string, p: PersonRow, body: unknown) =>
  app.request(oauthUrl(path), { method: "POST", headers: cookie(p), body: JSON.stringify(body) });
const get = (path: string, p: PersonRow) => app.request(oauthUrl(path), { headers: cookie(p) });
// Hono matches the mounted base without a trailing slash, so the list goes to the bare path.
const list = (p: PersonRow) => app.request(storeUrl(""), { headers: cookie(p) });
const del = (id: string, p: PersonRow) => app.request(storeUrl(`/${id}`), { method: "DELETE", headers: cookie(p) });

function stored(id: string) {
  return db.select().from(linkedAccounts).where(eq(linkedAccounts.id, id)).get()!;
}

/** A linked row without going through the browser dance, for the disconnect tests. */
function oauthAccount(personId: string, provider: OAuthProvider) {
  const grant: OAuthGrant = {
    provider, accessToken: ACCESS_1, refreshToken: REFRESH_1,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(), scopes: ["mail.read"],
  };
  return linkFromGrant(personId, { provider, account: "sage@example.com", verbs: ["mail_read"], provenance: "user" }, grant);
}

// reset-db.ts predates linked_accounts, so clear it first like routes.test.ts does, or the people foreign key trips.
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

beforeEach(() => { calls = []; db.delete(linkedAccounts).run(); resetDb(); cookieCache.clear(); setOAuthDepsForTests(DEPS); });
afterEach(() => { setOAuthDepsForTests(null); });

test("start hands back a PKCE URL and a state bound to the person who asked", async () => {
  const a = person();
  const b = person();
  const started = await post("/start", a, { provider: "google", account: "sage@example.com" });
  expect(started.status).toBe(200);
  const begun = (await started.json()) as { url: string; state: string };
  expect(begun.url).toContain("code_challenge_method=S256");
  expect(begun.state.length).toBeGreaterThan(0);
  // Another person cannot spend it, and theirs stays pending for them.
  const wrong = await get(`/callback?code=CODE-CANARY-1&state=${begun.state}`, b);
  expect(wrong.status).toBe(400);
  expect((await wrong.json()) as { error: string }).toMatchObject({ error: expect.stringContaining("does not belong to you") });
  expect(listAccounts(b.id)).toHaveLength(0);
  const own = await get(`/callback?code=CODE-CANARY-1&state=${begun.state}`, a);
  expect(own.status).toBe(200);
  expect(await own.text()).toContain("Account linked. You can close this tab and go back to MaiPai.");
  expect(listAccounts(a.id)).toHaveLength(1);
});

test("the callback stores the refresh token as the account's secret", async () => {
  const a = person();
  const begun = (await (await post("/start", a, { provider: "google", account: "sage@example.com", label: "Personal" })).json()) as { state: string };
  const done = await get(`/callback?code=CODE-CANARY-1&state=${begun.state}`, a);
  expect(done.status).toBe(200);
  const rows = listAccounts(a.id);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.auth).toBe("oauth");
  expect(rows[0]!.provider).toBe("google");
  expect(secretFor(a, rows[0]!.id, "mail_read")).toBe(REFRESH_1);
});

test("a household with no client id is told 409 not_configured, in words that name an admin", async () => {
  const a = person();
  setOAuthDepsForTests({ fetch: idp() });
  const res = await post("/start", a, { provider: "google", account: "sage@example.com" });
  expect(res.status).toBe(409);
  const body = (await res.json()) as { error: string; code: string };
  expect(body.code).toBe("not_configured");
  expect(body.error).toContain("admin");
});

test("no token canary reaches a response body or a log line", async () => {
  const lines: string[] = [];
  const spies = (["log", "info", "warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation(((...args: unknown[]) => { lines.push(args.map(String).join(" ")); }) as typeof console.log));
  const bodies: string[] = [];
  try {
    const a = person();
    bodies.push(JSON.stringify(await (await post("/start", a, { provider: "google", account: "sage@example.com" })).json())!);
    const begun = (await (await post("/start", a, { provider: "google", account: "marlow@example.com" })).json()) as { state: string };
    bodies.push(await (await get(`/callback?code=CODE-CANARY-1&state=${begun.state}`, a)).text());
    const startedDevice = (await (await post("/device/start", a, { account: "sage@outlook.com" })).json()) as { handle: string; status?: string };
    bodies.push(JSON.stringify(startedDevice)!);
    let pollBody = (await (await post("/device/poll", a, { handle: startedDevice.handle })).json()) as { status?: string };
    bodies.push(JSON.stringify(pollBody)!);
    if (pollBody.status === "pending") {
      pollBody = (await (await post("/device/poll", a, { handle: startedDevice.handle })).json()) as { status?: string };
      bodies.push(JSON.stringify(pollBody)!);
    }
    bodies.push(JSON.stringify(await (await list(a)).json())!);
    const victim = listAccounts(a.id).find((row) => row.provider === "google")!;
    bodies.push(JSON.stringify(await (await del(victim.id, a)).json())!);
    expect(bodies.length).toBeGreaterThanOrEqual(6);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  for (const body of bodies) {
    for (const canary of CANARIES) expect(body).not.toContain(canary);
  }
  const logged = lines.join("\n");
  for (const canary of CANARIES) expect(logged).not.toContain(canary);
});

test("the device flow starts with a user code and links on a later poll", async () => {
  const a = person();
  const started = (await (await post("/device/start", a, { account: "sage@outlook.com" })).json()) as {
    handle: string; userCode: string; verificationUri: string; expiresAt: string;
  };
  expect(started.userCode).toBe("USER-CANARY-1");
  expect(started.verificationUri).toBe("https://ms.example/codelanding");
  expect(started.expiresAt.length).toBeGreaterThan(0);
  let poll = await post("/device/poll", a, { handle: started.handle });
  expect(poll.status).toBe(200);
  let body = (await poll.json()) as { status: string; account?: { id: string } };
  if (body.status === "pending") {
    poll = await post("/device/poll", a, { handle: started.handle });
    expect(poll.status).toBe(200);
    body = (await poll.json()) as { status: string; account?: { id: string } };
  }
  expect(body.status).toBe("linked");
  expect(body.account).toBeDefined();
  expect(secretFor(a, body.account!.id, "mail_read")).toBe(REFRESH_1);
  // An unknown handle says so in the same words, and nothing more is linked.
  const stranger = await post("/device/poll", a, { handle: "no-such-handle" });
  expect(stranger.status).toBe(400);
  expect(listAccounts(a.id)).toHaveLength(1);
});

test("disconnecting an OAuth account revokes at the provider and says so in plain words", async () => {
  const a = person();
  const google = oauthAccount(a.id, "google");
  const goneGoogle = await del(google.id, a);
  expect(goneGoogle.status).toBe(200);
  expect(await goneGoogle.json()).toEqual({ success: true, note: "Access was removed at the provider." });
  expect(calls).toContain("revoke");
  expect(stored(google.id).status).toBe("revoked");
  const microsoft = oauthAccount(a.id, "microsoft");
  const goneMs = await del(microsoft.id, a);
  expect(goneMs.status).toBe(200);
  expect(await goneMs.json()).toEqual({ success: true, note: "Microsoft has no remove button we can press. Remove MaiPai at account.microsoft.com under Apps and services." });
  expect(stored(microsoft.id).status).toBe("revoked");
});
