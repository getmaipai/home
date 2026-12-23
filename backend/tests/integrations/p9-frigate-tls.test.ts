// INTEG-P9 (design 2026-12-22 section 3.1, F1): Frigate over https is trusted only by a pinned certificate fingerprint. Fakes only.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLanFetch } from "@/lib/lanFetch";
import { addressLanFetch } from "@/lib/connectors/instances";
import { clearPemCache, pemForPin, pinnedTls, probeCertificate } from "@/lib/net/pinnedTls";
import { frigateDefinition } from "@/lib/connectors/definitions/frigate";
import { problemCopy } from "@/lib/connectors/definitions/copy";

const FP = "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99";
const OTHER = "11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00";
const routes: Record<string, unknown> = { "/api/version": "0.18.4", "/api/profile": { username: "viewer", role: "viewer" }, "/api/config": { cameras: {} } };
const fakeFetch = async (input: string | URL | Request): Promise<Response> => {
  const hit = routes[String(input).replace(/^https?:\/\/[^/]+/, "").split("?")[0]!];
  return hit === undefined ? new Response("{}", { status: 404 }) : new Response(typeof hit === "string" ? hit : JSON.stringify(hit), { status: 200 });
};
const peers: string[] = [];
const peer = async (address: string): Promise<string | null> => { peers.push(address); return FP; };
const conn = (address: string, pin?: string) => ({ address, token: "viewer-jwt", fetch: fakeFetch as unknown as typeof fetch, peerFingerprint: peer, ...(pin === undefined ? {} : { pin }) });

describe("frigate https pin (P9)", () => {
  test("frigate https pin: unpinned offers the fingerprint", async () => {
    const tested = await frigateDefinition.test(conn("https://frigate.test:8971"));
    expect(tested.ok).toBe(false);
    expect(tested.problem).toBe("tls_unpinned");
    expect(tested.fingerprint).toBe(FP);
    const identity = await frigateDefinition.identify(conn("https://frigate.test:8971"));
    expect(identity).toMatchObject({ problem: "tls_unpinned", fingerprint: FP });
    expect(problemCopy.tls_unpinned).toContain("fingerprint");
  });

  test("frigate https pin: matching pin connects", async () => {
    const tested = await frigateDefinition.test(conn("https://frigate.test:8971", FP.toLowerCase()));
    expect(tested.ok).toBe(true);
    expect(tested.account).toBe("viewer");
    expect(await frigateDefinition.identify(conn("https://frigate.test:8971", FP))).toMatchObject({ version: "0.18.4" });
  });

  test("frigate https pin: a different pin is refused", async () => {
    const tested = await frigateDefinition.test(conn("https://frigate.test:8971", OTHER));
    expect(tested.ok).toBe(false);
    expect(tested.problem).toBe("tls_unpinned");
    expect(tested.fingerprint).toBe(FP);
  });

  test("frigate https pin: plain http needs no pin", async () => {
    peers.length = 0;
    const tested = await frigateDefinition.test(conn("http://frigate.test:5000"));
    expect(tested.ok).toBe(true);
    expect(peers).toEqual([]);
  });

  test("frigate https pin: the pin lives in a household setting", async () => {
    const { FRIGATE_TLS_PIN_KEY, HOUSEHOLD_SERVICE_SETTINGS_KEYS } = await import("@/settings/householdServiceKeys");
    expect(FRIGATE_TLS_PIN_KEY).toBe("household.frigate.tls_pin");
    expect(HOUSEHOLD_SERVICE_SETTINGS_KEYS.map((k) => k.key)).toContain(FRIGATE_TLS_PIN_KEY);
  });
});

// The real thing: two local self-signed TLS servers (127.0.0.1 is fine in a test), certificates made here with openssl.
type Served = { cert: string; key: string; server: ReturnType<typeof Bun.serve>; url: string };
const dir = mkdtempSync(join(tmpdir(), "frigate-pin-"));
const serve = (name: string): Served => {
  const keyPath = join(dir, `${name}.key`); const certPath = join(dir, `${name}.crt`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "2", "-subj", `/CN=${name}.invalid`], { stdio: "ignore" });
  const cert = readFileSync(certPath, "utf8"); const key = readFileSync(keyPath, "utf8");
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", tls: { cert, key }, fetch: () => new Response(`hello from ${name}`) });
  return { cert, key, server, url: `https://127.0.0.1:${server.port}` };
};
let A: Served; let B: Served; let pinA = ""; let pinB = "";
beforeAll(async () => { A = serve("a"); B = serve("b"); pinA = (await probeCertificate(A.url))!.fingerprint256; pinB = (await probeCertificate(B.url))!.fingerprint256; clearPemCache(); });
afterAll(() => { A.server.stop(true); B.server.stop(true); rmSync(dir, { recursive: true, force: true }); });
// The LAN guard (correctly) refuses 127.0.0.1, so the real requests use the same tls options lanFetch passes to fetch.
const asPinned = (served: Served, pin: string, pem: string) => async (path: string): Promise<{ ok: boolean; status?: number; text?: string }> => {
  try { const r = await fetch(`${served.url}${path}`, { tls: pinnedTls(pin, pem), proxy: "" } as RequestInit); return { ok: true, status: r.status, text: await r.text() }; } catch { return { ok: false }; }
};

describe("frigate https pin on the real connection (P9)", () => {
  test("frigate https pin: the right certificate with the right pin reads", async () => {
    const read = await asPinned(A, pinA.toLowerCase().replaceAll(":", ""), (await probeCertificate(A.url))!.pem)("/");
    expect(read).toMatchObject({ ok: true, status: 200, text: "hello from a" });
  });

  test("frigate https pin: a wrong pin is refused on the real request even though the probe saw the right certificate", async () => {
    const pemA = (await probeCertificate(A.url))!.pem;
    // The probe (server A) is genuine; the request goes to server B, which presents another certificate.
    expect((await asPinned(B, pinA, pemA)("/")).ok).toBe(false);
    // The right server with a pin that is not its fingerprint fails inside the connection too.
    expect((await asPinned(A, pinB, pemA)("/")).ok).toBe(false);
    // Server B's own certificate trusted as the anchor still needs B's fingerprint, so A's pin does not pass it.
    expect((await asPinned(B, pinA, (await probeCertificate(B.url))!.pem)("/")).ok).toBe(false);
  });

  test("frigate https pin: the PEM is only trusted when the probe shows the pinned fingerprint", async () => {
    clearPemCache();
    expect(await pemForPin(A.url, pinB)).toBeNull();
    expect(await pemForPin(A.url, pinA)).toContain("BEGIN CERTIFICATE");
  });

  test("frigate https pin: lanFetch builds https only with a pin", async () => {
    const urls: string[] = []; const tlsSeen: unknown[] = [];
    const fake = (async (input: string, init: RequestInit & { tls?: unknown }) => { urls.push(input); tlsSeen.push(init.tls); return new Response("ok"); }) as unknown as typeof fetch;
    await createLanFetch({ host: "192.168.1.20", port: 5000 }, { fetch: fake })("/api/version");
    await createLanFetch({ host: "192.168.1.20", port: 8971, tls: { pin: FP, pem: "PEM" } }, { fetch: fake })("/api/version");
    expect(urls).toEqual(["http://192.168.1.20:5000/api/version", "https://192.168.1.20:8971/api/version"]);
    expect(tlsSeen[0]).toBeUndefined();
    expect(tlsSeen[1]).toHaveProperty("checkServerIdentity");
    // The LAN guard is unchanged: a public address is still refused with a pin.
    expect(() => createLanFetch({ host: "8.8.8.8", port: 443, tls: { pin: FP, pem: "PEM" } })).toThrow();
    // A pin with no certificate to trust sends nothing.
    expect(await createLanFetch({ host: "192.168.1.20", port: 8971, tls: { pin: FP, pem: async () => null } }, { fetch: fake })("/")).toEqual({ ok: false, kind: "refused" });
    expect(urls.length).toBe(2);
  });

  test("frigate https pin: an https address without a stored pin fails closed; with one it is https", () => {
    const none = addressLanFetch("frigate", "https://192.168.1.20:8971", { read: () => "" });
    expect(none).toMatchObject({ ok: false, reason: "tls_unpinned" });
    expect(none.ok ? "" : none.message).toContain("Confirm");
    const pinned = addressLanFetch("frigate", "https://192.168.1.20:8971", { read: (key) => key === "household.frigate.tls_pin" ? FP : "" });
    expect(pinned).toMatchObject({ ok: true, host: "192.168.1.20", port: 8971 });
    // Other services never get https, and a public https address is a bad address, not a certificate question.
    expect(addressLanFetch("plex", "https://192.168.1.20:32400", { read: () => FP })).toMatchObject({ ok: false, reason: "bad_address" });
    expect(addressLanFetch("frigate", "https://example.com", { read: () => FP })).toMatchObject({ ok: false, reason: "bad_address" });
  });
});
