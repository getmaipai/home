import { describe, expect, test } from "bun:test";
import { fetchMealie } from "@/lib/mealie/mealie";
import { runMealieTool } from "@/lib/mealie/tool";
import type { ConnectorInstance } from "@/lib/connectors/instances";
const instance: ConnectorInstance = { type: "mealie", instance: "meals", label: "Meals", address: "http://192.168.1.21:9000", credentialRef: "mealie.token", options: {}, virtual: false };
const recipes = { items: Array.from({ length: 13 }, (_, i) => ({ name: `Recipe ${i}`, slug: `recipe-${i}`, totalTime: "30 minutes" })) };
function stub(status = 200, body: unknown = recipes) { const requests: { url: string; headers: Headers }[] = []; return { requests, fetch: async (url: string, init: RequestInit) => { requests.push({ url, headers: new Headers(init.headers) }); return new Response(JSON.stringify(body), { status }); } }; }
describe("Mealie service", () => {
  test("uses recipe search URL, bearer auth and returns at most ten shaped hits", async () => { const s = stub(); const result = await fetchMealie(instance, "recipes", "soup", { read: () => "not-a-real-token", fetch: s.fetch }); expect(s.requests[0]!.url).toBe("http://192.168.1.21:9000/api/recipes?search=soup"); expect(s.requests[0]!.headers.get("authorization")).toBe("Bearer not-a-real-token"); expect(result.ok && result.value).toHaveLength(10); });
  test("401 and network errors have plain lines", async () => { const unauthorized = await runMealieTool({ actor: { id: "p", role: "owner" }, band: "adult", args: { action: "recipes", query: "soup" }, callId: "c", deps: { instances: () => [instance], fetch: async () => ({ ok: false, kind: "unauthorized" }) } }); expect(unauthorized.userMessage).toContain("Check the token."); const network = await runMealieTool({ actor: { id: "p", role: "owner" }, band: "adult", args: { action: "recipes", query: "soup" }, callId: "c", deps: { instances: () => [instance], fetch: async () => ({ ok: false, kind: "unreachable" }) } }); expect(network.userMessage).toContain("could not reach it"); });
  test("unrelated role without access is refused", async () => { const out = await runMealieTool({ actor: { id: "p", role: "guest" as never }, band: "adult", args: { action: "plan" }, callId: "c", deps: { instances: () => [instance] } }); expect(out.status).toBe("rejected"); });
});
