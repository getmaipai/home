// CONN-UI-03: each Connections call is one call to Home's forwarder at the Stack's own path, and a refusal keeps the Stack's sentence.
import { afterEach, expect, test } from "bun:test";
import { StackClientError } from "@maipai/ui/src/stack/StackClient";
import { createHomeConnectionsClient } from "@/lib/stackConnectionsClient";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const stub = (fn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) => { globalThis.fetch = fn as never; };

test("calls go to /api/connections/stack with the Stack's path, method and body", async () => {
  const seen: string[] = [];
  stub(async (input, init) => { seen.push(`${init?.method ?? "GET"} ${String(input)}${init?.body ? ` ${String(init.body)}` : ""}`); return Response.json({}); });
  const client = createHomeConnectionsClient();
  await client.connections!.list();
  await client.connections!.pause("a b");
  await client.egress!.updateRoute("r1", { name: "x" });
  await client.egress!.deleteRule("purpose:web.search");
  expect(seen).toEqual([
    "GET /api/connections/stack/connections",
    "POST /api/connections/stack/connections/a%20b/pause {}",
    "PATCH /api/connections/stack/egress/routes/r1 {\"name\":\"x\"}",
    "DELETE /api/connections/stack/egress/rules?match=purpose%3Aweb.search",
  ]);
});

test("a refusal becomes a StackClientError with the Stack's sentence", async () => {
  stub(async () => Response.json({ error: "No such connection.", code: "not_found" }, { status: 404 }));
  await expect(createHomeConnectionsClient().connections!.remove("x")).rejects.toMatchObject({ message: "No such connection." });
  await expect(createHomeConnectionsClient().connections!.remove("x")).rejects.toBeInstanceOf(StackClientError);
});
