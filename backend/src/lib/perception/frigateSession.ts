// Signs in to Frigate (a viewer user, name:password) and makes signed-in LAN-only requests through addressLanFetch.
// The cookie lives in memory only; a 401 signs in again once.
import { addressLanFetch } from "@/lib/connectors/instances";
import { getHouseholdSettingValue } from "@/lib/settings";
import { FRIGATE_LOGIN_KEY, FRIGATE_NO_SIGNIN_KEY, FRIGATE_URL_KEY } from "@/settings/householdServiceKeys";

export type FrigateHttpResult = { ok: boolean; status?: number; text?: string; bytes?: Uint8Array; truncated?: boolean; headers?: Record<string, string>; kind?: string };
type HttpInit = { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string };
type Http = (path: string, init?: HttpInit) => Promise<FrigateHttpResult>;
/** `allowNoSignIn`: the household opted in to watching a Frigate whose own sign-in is turned off (its /api/login answers 404). */
export type FrigateSessionDeps = { http?: Http; url?: () => string; login?: () => string; allowNoSignIn?: () => boolean };

export function createFrigateSession(deps: FrigateSessionDeps = {}) {
  const url = deps.url ?? (() => String(getHouseholdSettingValue(FRIGATE_URL_KEY) ?? ""));
  const login = deps.login ?? (() => String(getHouseholdSettingValue(FRIGATE_LOGIN_KEY) ?? ""));
  const allowNoSignIn = deps.allowNoSignIn ?? (() => getHouseholdSettingValue(FRIGATE_NO_SIGNIN_KEY) === true);
  /** True after Frigate answered 404 to /api/login: its authentication is turned off, so there is no sign-in to make. */
  let authOff = false;
  const address = (withBytes = false) => addressLanFetch("frigate", url(), { withHeaders: true, ...(withBytes ? { withBytes: true, maxBytes: 4 * 1024 * 1024 } : {}) });
  /** Only an address the LAN guard approved, with the port it resolved (Frigate's default when none is typed). */
  const guardedAddress = () => { const conn = address(); return conn.ok ? { host: conn.host, port: conn.port } : null; };
  let cookie: string | null = null;
  const signIn = async (): Promise<FrigateHttpResult> => {
    const conn = address(); if (!conn.ok) return { ok: false, status: 0 } as FrigateHttpResult;
    const value = login(); const split = value.indexOf(":"); if (split < 1) return { ok: false, status: 401 } as FrigateHttpResult;
    const request: Http = deps.http ?? ((path, init) => conn.lanFetch(path, init));
    const r = await request("/api/login", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ user: value.slice(0, split), password: value.slice(split + 1) }) });
    authOff = r.ok && r.status === 404;
    const raw = r.headers?.["set-cookie"] ?? ""; const found = /(?:^|[,;\s])?(frigate_token=[^;,]+)/.exec(raw); cookie = r.ok && r.status === 200 ? found?.[1] ?? null : null;
    return r;
  };
  const request = async (path: string, init: HttpInit = {}): Promise<FrigateHttpResult> => {
    const conn = address(path.endsWith("latest.jpg?h=720")); if (!conn.ok) return { ok: false, kind: "refused" } as FrigateHttpResult;
    const http: Http = deps.http ?? ((p, i) => conn.lanFetch(p, i));
    // No Frigate sign-in set: a plain request, exactly as before sign-in support (an older Frigate with auth off).
    if (!login().includes(":")) return http(path, init);
    // Frigate's sign-in is off: plain requests only when the household opted in; otherwise the 404 stands and the caller reports it.
    if (authOff && allowNoSignIn()) return http(path, init);
    if (!cookie) { const auth = await signIn(); if (authOff && allowNoSignIn()) return http(path, init); if (!auth.ok || auth.status !== 200 || !cookie) return auth; }
    const doFetch = () => http(path, { ...init, headers: { ...init.headers, cookie: cookie! } });
    let result = await doFetch(); if (result.ok && result.status === 401) { cookie = null; const auth = await signIn(); if (!auth.ok || auth.status !== 200 || !cookie) return auth; result = await doFetch(); }
    return result;
  };
  return { guardedAddress, signIn, request, cookie: () => cookie, authOff: () => authOff, allowNoSignIn, profile: async () => { const r = await request("/api/profile", { headers: { accept: "application/json" } }); if (!r.ok || r.status !== 200) return null; try { const x = JSON.parse(r.text ?? ""); return typeof x.role === "string" ? x.role : null; } catch { return null; } } };
}
