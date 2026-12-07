import { describe, expect, test } from "bun:test";
import { createLanFetch } from "../src/lib/lanFetch";

const rejectedHosts = ["127.0.0.1", "169.254.169.254", "100.64.1.1", "example.com", "::1", "192.168.1.1.evil.com", "0.0.0.0", "224.0.0.1", "8.8.8.8"];

describe("createLanFetch", () => {
  test("rejects hosts outside RFC1918 IPv4", () => {
    for (const host of rejectedHosts) expect(() => createLanFetch({ host, port: 80 })).toThrow("This address is not on your home network.");
  });

  test("accepts RFC1918 hosts and builds the URL from host, port and path", async () => {
    for (const host of ["192.168.50.20", "10.1.2.3"]) {
      let requested = "";
      const lanFetch = createLanFetch({ host, port: 8123 }, { fetch: async (input) => { requested = String(input); return new Response("ok"); } });
      expect(await lanFetch("/api/" )).toEqual({ ok: true, status: 200, text: "ok", truncated: false });
      expect(requested).toBe(`http://${host}:8123/api/`);
    }
  });

  test("refuses URL-like and authority-like paths", async () => {
    const lanFetch = createLanFetch({ host: "192.168.50.20", port: 80 }, { fetch: async () => new Response("unexpected") });
    for (const path of ["https://example.com", "//example.com/path", "/@example.com"]) expect(await lanFetch(path)).toEqual({ ok: false, kind: "refused" });
  });

  test("does not follow redirects", async () => {
    const lanFetch = createLanFetch({ host: "10.1.2.3", port: 80 }, { fetch: async (_input, init) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } });
    } });
    expect(await lanFetch("/redirect")).toEqual({ ok: false, kind: "refused" });
  });

  test("caps response bytes and marks truncation", async () => {
    const lanFetch = createLanFetch({ host: "10.1.2.3", port: 80 }, { maxBytes: 5, fetch: async () => new Response("abcdefgh") });
    expect(await lanFetch("/large")).toEqual({ ok: true, status: 200, text: "abcde", truncated: true });
  });

  test("returns sanitized connect and timeout failures", async () => {
    const url = "http://192.168.50.20:8123/failure";
    const message = "socket failed for " + url;
    const connectFailure = createLanFetch({ host: "192.168.50.20", port: 8123 }, { fetch: async () => { throw new Error(message); } });
    const connectResult = await connectFailure("/failure");
    expect(connectResult).toEqual({ ok: false, kind: "unreachable" });
    expect(JSON.stringify(connectResult)).not.toContain(url);
    expect(JSON.stringify(connectResult)).not.toContain(message);

    const timeout = createLanFetch({ host: "192.168.50.20", port: 8123 }, { timeoutMs: 1, fetch: (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error(message)), { once: true });
    }) });
    const timeoutResult = await timeout("/failure");
    expect(timeoutResult).toEqual({ ok: false, kind: "timeout" });
    expect(JSON.stringify(timeoutResult)).not.toContain(url);
    expect(JSON.stringify(timeoutResult)).not.toContain(message);
  });

  test("drops routing and framing headers but keeps credentials", async () => {
    let seen: Headers | undefined;
    const lanFetch = createLanFetch({ host: "192.168.50.20", port: 8123 }, { fetch: async (_url, init) => { seen = init.headers as Headers; return new Response("ok"); } });
    await lanFetch("/api/", { headers: { Host: "evil.example", "Content-Length": "9", Authorization: "Bearer t", "Proxy-Authorization": "x", "Content-Type": "application/json" } });
    expect(seen?.get("host")).toBeNull();
    expect(seen?.get("content-length")).toBeNull();
    expect(seen?.get("proxy-authorization")).toBeNull();
    expect(seen?.get("authorization")).toBe("Bearer t");
    expect(seen?.get("content-type")).toBe("application/json");
  });

  test("refuses only redirect statuses; 304 passes through", async () => {
    const mk = (status: number) => createLanFetch({ host: "10.1.2.3", port: 80 }, { fetch: async () => new Response(null, { status }) });
    expect(await mk(302)("/x")).toEqual({ ok: false, kind: "refused" });
    expect(await mk(307)("/x")).toEqual({ ok: false, kind: "refused" });
    expect(await mk(304)("/x")).toEqual({ ok: true, status: 304, text: "", truncated: false });
  });

  test("PROPFIND is refused unless the connection allows it, and then carries its body and Depth header", async () => {
    let seen: { method?: string; body?: unknown; depth?: string | null } = {};
    const fetcher = async (_input: string, init: RequestInit) => { seen = { method: init.method, body: init.body, depth: new Headers(init.headers).get("depth") }; return new Response("<x/>", { status: 207 }); };
    expect(await createLanFetch({ host: "10.1.2.3", port: 80 }, { fetch: fetcher })("/d/", { method: "PROPFIND", body: "<p/>" })).toEqual({ ok: false, kind: "refused" });
    const allowed = createLanFetch({ host: "10.1.2.3", port: 80, allowPropfind: true }, { fetch: fetcher });
    expect(await allowed("/d/", { method: "PROPFIND", body: "<p/>", headers: { Depth: "1" } })).toEqual({ ok: true, status: 207, text: "<x/>", truncated: false });
    expect(seen).toEqual({ method: "PROPFIND", body: "<p/>", depth: "1" });
  });

  test("withBytes adds the raw bytes; the default shape has none", async () => {
    const lanFetch = createLanFetch({ host: "10.1.2.3", port: 80 }, { fetch: async () => new Response(new Uint8Array([37, 80, 68, 70])), withBytes: true });
    const result = await lanFetch("/f.pdf");
    expect(result.ok && Array.from(result.bytes ?? [])).toEqual([37, 80, 68, 70]);
  });
});
