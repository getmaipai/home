// Frigate events over Frigate's own websocket with a viewer sign-in (no broker), plus the signed-in session it uses.
import { afterEach, expect, test } from "bun:test";
import { createFrigateIngest, frigateIngestStatus } from "@/lib/perception/frigateMqtt";
import { createFrigateSession, type FrigateHttpResult } from "@/lib/perception/frigateSession";
import { createLanFetch } from "@/lib/lanFetch";

type FakeSocket = { url: string; headers: Record<string, string>; sent: string[]; send(x: string): void; close(): void; onopen?: () => void; onmessage?: (event: { data: string }) => void; onclose?: () => void };
const opened: FakeSocket[] = [];
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); opened.length = 0; });
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const result = (req: any) => ({ source_id: req.source_id, at: new Date().toISOString(), objects: [], people: [], vehicles: [], packages: [], carriers: [], narration: "", confidence: 0, tiers: [], withheld: [] });
const frame = (topic: string, payload: unknown) => JSON.stringify({ topic, payload: JSON.stringify(payload) });
const ev = (id: string, type: string, extra = {}) => ({ type, before: {}, after: { id, camera: "Front Door", label: "car", current_zones: [], entered_zones: [], top_score: .8, start_time: 100, ...extra } });

function setup(opts: { frigateLogin?: string; role?: string; loginStatus?: number; mqttUrl?: string; connect?: any; noSignIn?: boolean } = {}) {
  const { frigateLogin = "viewer:secret", role = "viewer", loginStatus = 200, mqttUrl = "" } = opts;
  const requests: any[] = []; const http: any[] = []; const catchups: number[] = [];
  const ingest = createFrigateIngest({
    settings: () => ({ url: "http://192.168.1.23:8971", mqttUrl, login: "", frigateLogin, noSignIn: opts.noSignIn === true }),
    sessionHttp: async (path: string, init: any): Promise<FrigateHttpResult> => {
      http.push({ path, init });
      if (path === "/api/login") return loginStatus === 200 ? { ok: true, status: 200, text: "", headers: { "set-cookie": "frigate_token=abc; HttpOnly" }, truncated: false } : { ok: true, status: loginStatus, text: "", headers: {}, truncated: false };
      if (path === "/api/profile") return { ok: true, status: 200, text: JSON.stringify({ role }), headers: {}, truncated: false };
      return { ok: true, status: 200, text: "[]", headers: {}, truncated: false };
    },
    openSocket: (url: string, headers: Record<string, string>) => { const s: FakeSocket = { url, headers, sent: [], send(x) { this.sent.push(x); }, close() {} }; opened.push(s); queueMicrotask(() => s.onopen?.()); return s as any; },
    ...(opts.connect ? { connect: opts.connect } : {}),
    fetchPicture: async () => new Uint8Array([1]),
    fetchEventsAfter: async (s: number) => { catchups.push(s); return []; },
    recognize: async (req: any) => { requests.push(req); return result(req) as any; },
  });
  cleanups.push(() => ingest.stop()); ingest.start();
  return { ingest, requests, http, catchups };
}

test("a viewer sign-in opens Frigate's websocket with the cookie and sends only onConnect; events become recognitions", async () => {
  const x = setup(); await wait();
  expect(x.http[0].path).toBe("/api/login"); expect(x.http[0].init.method).toBe("POST"); expect(JSON.parse(x.http[0].init.body)).toEqual({ user: "viewer", password: "secret" });
  expect(opened[0]?.url).toBe("ws://192.168.1.23:8971/ws"); expect(opened[0]?.headers.Cookie).toBe("frigate_token=abc");
  opened[0]!.onmessage?.({ data: frame("events", ev("e1", "new", { current_zones: ["driveway"] })) }); await wait();
  opened[0]!.onmessage?.({ data: frame("events", ev("e1", "update", { current_zones: ["driveway"], top_score: .95 })) }); await wait(5300);
  expect(x.requests.length).toBe(2); expect(x.requests[0].hints.zones).toEqual(["driveway"]);
  expect(opened[0]!.sent).toEqual([JSON.stringify({ topic: "onConnect", message: "", retain: false })]);
  expect(frigateIngestStatus()).toMatchObject({ source: "websocket", connected: true, role: "viewer", problem: null });
}, 15_000);

test("an lpr tracked_object_update adds the plate; other topics and malformed frames are ignored", async () => {
  const x = setup(); await wait(); const s = opened[0]!;
  s.onmessage?.({ data: frame("events", ev("e2", "new")) }); await wait();
  s.onmessage?.({ data: frame("tracked_object_update", { type: "lpr", id: "e2", plate: "ABC1234", score: .91, camera: "Front Door" }) }); await wait(5300);
  expect(x.requests.at(-1).hints.plate.text).toBe("ABC1234");
  const before = x.requests.length;
  expect(() => { s.onmessage?.({ data: frame("stats", {}) }); s.onmessage?.({ data: frame("Porch/motion", "ON") }); s.onmessage?.({ data: "nope" }); s.onmessage?.({ data: JSON.stringify({ topic: "events", payload: "{bad" }) }); }).not.toThrow();
  await wait(); expect(x.requests.length).toBe(before);
}, 15_000);

test("no Frigate sign-in and no broker: nothing starts, never anonymous", async () => {
  const x = setup({ frigateLogin: "" }); await wait();
  expect(opened).toHaveLength(0); expect(x.http).toHaveLength(0); expect(frigateIngestStatus().source).toBe("off");
});

test("a refused sign-in reports login_refused and opens no socket", async () => {
  setup({ loginStatus: 401 }); await wait();
  expect(opened).toHaveLength(0); expect(frigateIngestStatus()).toMatchObject({ source: "websocket", connected: false, problem: "login_refused" });
});

test("an admin sign-in is reported as admin_login and events still flow", async () => {
  const x = setup({ frigateLogin: "admin:secret", role: "admin" }); await wait();
  expect(frigateIngestStatus().problem).toBe("admin_login");
  opened[0]!.onmessage?.({ data: frame("events", ev("e3", "new")) }); await wait(); expect(x.requests).toHaveLength(1);
});

test("a closed socket signs in again, reconnects and catches up from the last start time", async () => {
  const x = setup(); await wait();
  opened[0]!.onmessage?.({ data: frame("events", ev("e4", "new")) }); await wait();
  opened[0]!.onclose?.(); await wait(1200);
  expect(opened.length).toBe(2); expect(x.http.filter((h) => h.path === "/api/login")).toHaveLength(2); expect(x.catchups).toEqual([100]);
});

test("a broker address keeps the MQTT source and opens no websocket", async () => {
  const connected: any[] = [];
  const fakeClient = { on() { return fakeClient; }, subscribe() {}, end(_f: boolean, _o: object, cb: () => void) { cb(); } };
  setup({ mqttUrl: "mqtt://192.168.1.23:1883", connect: (url: string, options: any) => { connected.push({ url, options }); return fakeClient; } }); await wait();
  expect(connected).toHaveLength(1); expect(connected[0].options.username).toBeUndefined(); expect(opened).toHaveLength(0); expect(frigateIngestStatus().source).toBe("mqtt");
});

test("session: a 401 on a picture signs in again once and retries once with the cookie", async () => {
  const calls: any[] = []; let pictureTries = 0;
  const session = createFrigateSession({ url: () => "http://192.168.1.23:8971", login: () => "viewer:secret", http: async (path, init) => {
    calls.push({ path, cookie: init?.headers?.cookie });
    if (path === "/api/login") return { ok: true, status: 200, text: "", headers: { "set-cookie": `frigate_token=t${calls.length}; HttpOnly` } };
    pictureTries++; return { ok: true, status: pictureTries === 1 ? 401 : 200, text: "img" };
  } });
  const r = await session.request("/api/Porch/latest.jpg?h=720");
  expect(r.status).toBe(200); expect(pictureTries).toBe(2);
  expect(calls.map((c) => c.path)).toEqual(["/api/login", "/api/Porch/latest.jpg?h=720", "/api/login", "/api/Porch/latest.jpg?h=720"]);
  expect(calls[1].cookie).toBe("frigate_token=t1"); expect(calls[3].cookie).toBe("frigate_token=t3");
});

test("session: a non-LAN address is refused with no request; no sign-in set sends a plain request", async () => {
  const calls: string[] = [];
  const outside = createFrigateSession({ url: () => "http://8.8.8.8:8971", login: () => "viewer:secret", http: async (path) => { calls.push(path); return { ok: true, status: 200, text: "" }; } });
  expect((await outside.request("/api/events")).ok).toBe(false); expect(outside.guardedAddress()).toBeNull(); expect(calls).toEqual([]);
  const plain = createFrigateSession({ url: () => "http://192.168.1.23:5000", login: () => "", http: async (path, init) => { calls.push(`${path} cookie=${init?.headers?.cookie ?? "none"}`); return { ok: true, status: 200, text: "[]" }; } });
  expect((await plain.request("/api/events")).status).toBe(200); expect(calls).toEqual(["/api/events cookie=none"]);
  expect(plain.guardedAddress()).toEqual({ host: "192.168.1.23", port: 5000 });
});

test("lanFetch returns response headers only when asked", async () => {
  const fetch = async () => new Response("ok", { status: 200, headers: { "Set-Cookie": "frigate_token=abc; HttpOnly" } });
  const withHeaders = await createLanFetch({ host: "192.168.1.23", port: 8971 }, { fetch, withHeaders: true })("/api/login", { method: "POST", body: "{}" });
  const without = await createLanFetch({ host: "192.168.1.23", port: 8971 }, { fetch })("/api/login", { method: "POST", body: "{}" });
  expect(withHeaders.ok && withHeaders.headers?.["set-cookie"]).toContain("frigate_token=abc");
  expect(without.ok && "headers" in without).toBe(false);
});

test("Frigate with its sign-in turned off (login 404): reported as auth_off, no socket, no silent fallback", async () => {
  const x = setup({ loginStatus: 404 }); await wait();
  expect(opened).toHaveLength(0); expect(x.http.map((h: any) => h.path)).toEqual(["/api/login"]);
  expect(frigateIngestStatus()).toMatchObject({ source: "websocket", connected: false, problem: "auth_off" });
});

test("login 404 with the household's opt-in: watches without a cookie, reported as no_signin", async () => {
  const x = setup({ loginStatus: 404, noSignIn: true }); await wait();
  expect(opened).toHaveLength(1); expect(opened[0]!.headers.Cookie).toBeUndefined();
  expect(frigateIngestStatus()).toMatchObject({ source: "websocket", connected: true, role: "viewer", problem: "no_signin" });
  opened[0]!.onmessage?.({ data: frame("events", ev("e9", "new")) }); await wait(); expect(x.requests).toHaveLength(1);
});

test("no sign-in set but the household opted in: no login attempt, socket without a cookie", async () => {
  const x = setup({ frigateLogin: "", noSignIn: true }); await wait();
  expect(x.http.some((h: any) => h.path === "/api/login")).toBe(false); expect(opened).toHaveLength(1); expect(opened[0]!.headers.Cookie).toBeUndefined();
  expect(frigateIngestStatus()).toMatchObject({ source: "websocket", problem: "no_signin" });
});

test("session: after a login 404, requests fail without the opt-in and go plain with it", async () => {
  const mk = (allow: boolean) => { const calls: string[] = []; const session = createFrigateSession({ url: () => "http://192.168.1.23:8971", login: () => "viewer:secret", allowNoSignIn: () => allow, http: async (path) => { calls.push(path); return path === "/api/login" ? { ok: true, status: 404, text: "" } : { ok: true, status: 200, text: "[]" }; } }); return { session, calls }; };
  const off = mk(false); const r1 = await off.session.request("/api/events");
  expect(r1.status).toBe(404); expect(off.session.authOff()).toBe(true); expect(off.calls).toEqual(["/api/login"]);
  const on = mk(true); const r2 = await on.session.request("/api/events");
  expect(r2.status).toBe(200); expect(on.calls).toEqual(["/api/login", "/api/events"]);
});
