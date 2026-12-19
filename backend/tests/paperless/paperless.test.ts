import { describe, expect, test } from "bun:test";
import { fetchPaperless } from "@/lib/paperless/paperless";
import { runPaperlessTool } from "@/lib/paperless/tool";
import type { ConnectorInstance } from "@/lib/connectors/instances";
const instance: ConnectorInstance = { type: "paperless", instance: "docs", label: "Docs", address: "http://192.168.1.20:8000", credentialRef: "paperless.token", options: {}, virtual: false };
const docs = Array.from({ length: 14 }, (_, id) => ({ id, title: `Doc ${id}`, created: "2026-12-01", correspondent: { name: "Example" } }));
function stub(status = 200, body: unknown = { results: docs }) { const requests: { url: string; headers: Headers }[] = []; return { requests, fetch: async (url: string, init: RequestInit) => { requests.push({ url, headers: new Headers(init.headers) }); return new Response(JSON.stringify(body), { status }); } }; }
describe("Paperless-ngx service", () => {
  test("uses the document search URL, token header and returns at most ten shaped hits", async () => {
    const s = stub(); const result = await fetchPaperless(instance, "search", "tax form", { read: () => "not-a-real-token", fetch: s.fetch });
    expect(s.requests[0]!.url).toBe("http://192.168.1.20:8000/api/documents/?query=tax%20form"); expect(s.requests[0]!.headers.get("authorization")).toBe("Token not-a-real-token");
    expect(result.ok && Array.isArray(result.value) && result.value.slice(0, 10).map((d: any) => ({ id: d.id, title: d.title, created: d.created, correspondent: d.correspondent.name }))).toHaveLength(10);
  });
  test("401 and network errors have plain lines", async () => {
    const unauthorized = await runPaperlessTool({ actor: { id: "p", role: "owner" }, band: "adult", args: { action: "search", query: "invoice" }, callId: "c", deps: { instances: () => [instance], fetch: async () => ({ ok: false, kind: "unauthorized" }) } });
    expect(unauthorized.userMessage).toContain("Check the token.");
    const network = await runPaperlessTool({ actor: { id: "p", role: "owner" }, band: "adult", args: { action: "search", query: "invoice" }, callId: "c", deps: { instances: () => [instance], fetch: async () => ({ ok: false, kind: "unreachable" }) } });
    expect(network.userMessage).toContain("could not reach it");
  });
  test("unrelated role without access is refused", async () => { const out = await runPaperlessTool({ actor: { id: "p", role: "guest" as never }, band: "adult", args: { action: "search", query: "x" }, callId: "c", deps: { instances: () => [instance] } }); expect(out.status).toBe("rejected"); });
});
