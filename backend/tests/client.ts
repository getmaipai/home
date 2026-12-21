import { app } from "@/app";

// A tiny cookie-jar wrapper around Hono's app.request so tests read like
// an HTTP client instead of hand-threading Set-Cookie headers.
export class TestClient {
  private cookie: string | null = null;
  constructor(private remoteAddress?: string) {}
  setCookieForTests(value: string) { this.cookie = `session=${value}`; }

  setRemoteAddress(address: string): void {
    this.remoteAddress = address;
  }

  private get server() {
    const address = this.remoteAddress ?? "127.0.0.1";
    return {
      requestIP: () => ({ address, family: address.includes(":") ? "IPv6" : "IPv4", port: 12345 }),
    };
  }

  async request(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { host: "localhost", ...init.headers };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (this.cookie) headers["cookie"] = this.cookie;

    const res = await app.request(new URL(path, "https://localhost"), {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    }, { server: this.server });

    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0]!;
    return res;
  }

  get(path: string, headers?: Record<string, string>) {
    return this.request(path, { method: "GET", headers });
  }

  post(path: string, body?: unknown, headers?: Record<string, string>) {
    return this.request(path, { method: "POST", body: body ?? {}, headers });
  }

  put(path: string, body?: unknown, headers?: Record<string, string>) {
    return this.request(path, { method: "PUT", body: body ?? {}, headers });
  }

  delete(path: string, body?: unknown, headers?: Record<string, string>) {
    return this.request(path, { method: "DELETE", body, headers });
  }

  // For multipart uploads (voice.test.ts's cloned-voice tests): the plain
  // request() above always JSON-encodes `body`, which would turn a real
  // FormData into "{}". fetch sets its own multipart boundary header from
  // the FormData instance, so this bypasses request()'s content-type
  // logic entirely rather than trying to make one code path handle both.
  async postForm(path: string, form: FormData): Promise<Response> {
    const headers: Record<string, string> = { host: "localhost" };
    if (this.cookie) headers["cookie"] = this.cookie;
    const res = await app.request(path, { method: "POST", headers, body: form }, { server: this.server });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0]!;
    return res;
  }

  // For a raw binary body (stt.test.ts's WAV upload): the plain
  // request() above always JSON-encodes `body`, the same reason
  // postForm() exists for FormData - a real Uint8Array body needs its
  // own bypass too, with a caller-supplied content-type since there's no
  // single right default the way JSON has one.
  async postBytes(path: string, bytes: Uint8Array, contentType: string): Promise<Response> {
    const headers: Record<string, string> = { host: "localhost", "content-type": contentType };
    if (this.cookie) headers["cookie"] = this.cookie;
    const res = await app.request(path, { method: "POST", headers, body: bytes }, { server: this.server });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0]!;
    return res;
  }

  // For a streamed body with no Content-Length (identifyRoute.test.ts): the request is chunked, so only a streaming limit can stop it.
  async postStream(path: string, stream: ReadableStream<Uint8Array>, contentType: string): Promise<Response> {
    const headers: Record<string, string> = { host: "localhost", "content-type": contentType };
    if (this.cookie) headers["cookie"] = this.cookie;
    const res = await app.request(path, { method: "POST", headers, body: stream, duplex: "half" } as RequestInit, { server: this.server });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0]!;
    return res;
  }

  async putStream(path: string, stream: ReadableStream<Uint8Array>, contentType: string): Promise<Response> {
    const headers: Record<string, string> = { host: "localhost", "content-type": contentType };
    if (this.cookie) headers["cookie"] = this.cookie;
    const res = await app.request(path, { method: "PUT", headers, body: stream, duplex: "half" } as RequestInit, { server: this.server });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0]!;
    return res;
  }

  clearCookie(): void {
    this.cookie = null;
  }

  // For a real WebSocket client (stt.test.ts): app.request() can't drive
  // a WS upgrade at all, so those tests need the raw session cookie to
  // hand to a real `new WebSocket(url, { headers })` call instead of
  // going through this class's own request() at all.
  getCookie(): string | null {
    return this.cookie;
  }
}
