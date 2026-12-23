// INTEG-P3: Home Assistant OAuth sign-in for the household's own instance. One browser round trip (begin, then finish with the code the
// callback carries), then a silent refresh while the token lives. Tokens live in household settings and never travel in a returned value
// or a log line: what comes back is the address and whether the sign-in worked.
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import type { Problem } from "@/lib/connectors/definitions/types";

/** A pending sign-in: the address it was started against, and when it stops being usable. Held in memory only. */
type Pending = { address: string; expiresAt: number; clientId: string };

const STATE_TTL_MS = 600_000;
const REFRESH_MARGIN_MS = 60_000;
const DEFAULT_CLIENT_ID = "https://hub.example.com";
/** INTEG-P3: where the callback route is mounted (app.ts /api/integrations + routes/integrations.ts); HA requires the redirect to share the client_id host. */
export const HA_OAUTH_CALLBACK_PATH = "/api/integrations/oauth/ha/callback";

const pending = new Map<string, Pending>();
const reauthMarked = new Set<string>();

export type HaOauthView = { type: "home_assistant"; instance: string; address: string };
export type HaOauthDeps = { fetch?: typeof fetch; now?: () => number; clientId?: string };

const http = (deps: HaOauthDeps): typeof fetch => deps.fetch ?? globalThis.fetch;
const stamp = (deps: HaOauthDeps): number => (deps.now ? deps.now() : Date.now());
const clientIdOf = (deps: HaOauthDeps): string => (deps.clientId && deps.clientId.trim() ? deps.clientId.trim() : DEFAULT_CLIENT_ID);
const textOf = (key: string): string => { const value = getHouseholdSettingValue(key); return typeof value === "string" ? value.trim() : ""; };
const numberOf = (key: string): number => { const value = getHouseholdSettingValue(key); return typeof value === "number" && Number.isFinite(value) ? value : 0; };
const reauthKey = (type: string, instance: string): string => `${type}/${instance || "default"}`;

async function postToken(address: string, form: URLSearchParams, deps: HaOauthDeps): Promise<{ ok: true; status: number; body: Record<string, unknown> } | { ok: false; status: number }> {
  try {
    const response = await http(deps)(`${address.replace(/\/$/, "")}/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    let body: unknown = {};
    try { body = await response.json(); } catch { body = {}; }
    return { ok: true, status: response.status, body: body && typeof body === "object" ? (body as Record<string, unknown>) : {} };
  } catch { return { ok: false, status: 0 }; }
}

function expiresInMs(body: Record<string, unknown>, now: number): number {
  const seconds = typeof body.expires_in === "number" && Number.isFinite(body.expires_in) ? body.expires_in : 0;
  return seconds > 0 ? now + seconds * 1000 : 0;
}

/** INTEG-P3: Starts the browser sign-in and hands back the URL to open plus the state that finishes it. */
export function beginHaOauth({ address, ...deps }: { address: string } & HaOauthDeps): { authorizeUrl: string; state: string } {
  const base = address.trim().replace(/\/$/, "");
  const clientId = clientIdOf(deps);
  const state = crypto.randomUUID().replaceAll("-", "");
  pending.set(state, { address: base, expiresAt: stamp(deps) + STATE_TTL_MS, clientId });
  const query = new URLSearchParams({ client_id: clientId, redirect_uri: `${clientId}${HA_OAUTH_CALLBACK_PATH}`, state });
  return { authorizeUrl: `${base}/auth/authorize?${query.toString()}`, state };
}

/** INTEG-P3: Trades the code the callback carried for tokens and stores them. Single use: a state works once, and only inside its ten minutes. */
export async function finishHaOauth({ state, code, ...deps }: { state: string; code: string } & HaOauthDeps): Promise<{ ok: true; view: HaOauthView } | { ok: false; error: string }> {
  const held = pending.get(state);
  if (!held) return { ok: false, error: "That sign-in link is no longer valid. Start the Home Assistant sign-in again." };
  pending.delete(state);
  if (stamp(deps) > held.expiresAt) return { ok: false, error: "That sign-in link expired. Start the Home Assistant sign-in again." };
  const clientId = held.clientId;
  const sent = await postToken(held.address, new URLSearchParams({ grant_type: "authorization_code", code, client_id: clientId }), deps);
  if (!sent.ok) return { ok: false, error: "Home Assistant did not answer. Check that it is on, then start the sign-in again." };
  const accessToken = typeof sent.body.access_token === "string" ? sent.body.access_token : "";
  if (!accessToken) return { ok: false, error: "Home Assistant refused that sign-in. Open its profile page and check the code, then try again." };
  const refreshToken = typeof sent.body.refresh_token === "string" ? sent.body.refresh_token : "";
  const now = stamp(deps);
  setHouseholdSettingValue("home.access_token", accessToken);
  if (refreshToken) setHouseholdSettingValue("home.refresh_token", refreshToken);
  setHouseholdSettingValue("home.token_expires_at", expiresInMs(sent.body, now));
  setHouseholdSettingValue("home.base_url", held.address);
  reauthMarked.delete(reauthKey("home_assistant", "default"));
  return { ok: true, view: { type: "home_assistant", instance: "default", address: held.address } };
}

/** INTEG-P3: True when Home Assistant answered 400 invalid_grant, which only a new browser sign-in clears. */
const revoked = (sent: { ok: boolean; status: number; body: Record<string, unknown> }): boolean => sent.ok && sent.status === 400 && sent.body.error === "invalid_grant";

/** INTEG-P3: The token to call Home Assistant with: the stored one while it has more than a minute to live, a fresh one otherwise. With no refresh
 * token stored, a pasted long-lived token is used as it is, so the paste fallback keeps working. */
export async function haAccessToken(deps: HaOauthDeps = {}): Promise<{ ok: true; token: string } | { ok: false; problem: Problem; reauth?: boolean }> {
  const accessToken = textOf("home.access_token");
  const refreshToken = textOf("home.refresh_token");
  const expiresAt = numberOf("home.token_expires_at");
  const now = stamp(deps);
  if (!refreshToken) return accessToken ? { ok: true, token: accessToken } : { ok: false, problem: "bad_login", reauth: true };
  if (accessToken && expiresAt - REFRESH_MARGIN_MS > now) return { ok: true, token: accessToken };
  const sent = await postToken(textOf("home.base_url"), new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientIdOf(deps) }), deps);
  if (!sent.ok) { reauthMarked.add(reauthKey("home_assistant", "default")); return { ok: false, problem: "unreachable", reauth: true }; }
  const next = typeof sent.body.access_token === "string" ? sent.body.access_token : "";
  if (!next) { reauthMarked.add(reauthKey("home_assistant", "default")); return { ok: false, problem: revoked(sent) ? "bad_login" : "unreachable", reauth: true }; }
  const nextRefresh = typeof sent.body.refresh_token === "string" && sent.body.refresh_token ? sent.body.refresh_token : refreshToken;
  setHouseholdSettingValue("home.access_token", next);
  setHouseholdSettingValue("home.refresh_token", nextRefresh);
  setHouseholdSettingValue("home.token_expires_at", expiresInMs(sent.body, now));
  reauthMarked.delete(reauthKey("home_assistant", "default"));
  return { ok: true, token: next };
}

/** INTEG-P3: True when the stored sign-in was refused and only a new browser sign-in clears it. */
export function needsReauth(type: string, instance: string): boolean { return reauthMarked.has(reauthKey(type, instance)); }

/** INTEG-P3: Test-only: forget every pending sign-in and every reauth mark. */
export function __resetHaOauthForTests(): void { pending.clear(); reauthMarked.clear(); }