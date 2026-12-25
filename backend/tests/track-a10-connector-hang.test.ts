// A connector that never answers its tool list must not hold up the answer or the other connectors, and is asked once, not every round.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { mcpConnectors, people, sessions } from "@/db/schema";
import { __setConnectorDepsForTests, addConnector, approveConnector } from "@/lib/mcp/registry";
import type { ConnectorDeps } from "@/lib/mcp/connector";
import { resetDb } from "./reset-db";
import type { StubLlmServerHandle } from "@maipai/spec/llm/ts/stubServer.js";

let stub: StubLlmServerHandle;
let hungListCalls = 0;
const fake: ConnectorDeps = { createTransport: (transport) => transport as never, createClient: () => {
  let hangs = false;
  return {
    async connect(transport: any) { hangs = String(transport.url).includes("9871"); }, async close() {},
    async listTools() {
      if (hangs) { hungListCalls++; return new Promise<never>(() => undefined); }
      return { tools: [{ name: "hello", description: "Returns a greeting", inputSchema: { type: "object", properties: {} } }] } as never;
    },
    async callTool() { return { content: [{ type: "text", text: "Hello from MCP" }], isError: false } as never; },
  };
} };

beforeEach(() => { resetDb(); hungListCalls = 0; __setConnectorDepsForTests(fake); });
afterAll(async () => { await stub?.stop(); delete process.env.MAIPAI_LLAMA_SERVER_URL; __setConnectorDepsForTests(null); db.delete(mcpConnectors).run(); resetDb(); });

test("a hung connector costs one short wait, the healthy connector's tool is still offered and the answer arrives", async () => {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  let asked = false;
  stub = startStubLlmServer(0, { scriptedChatReply: () => "All done.", scriptedToolCalls: (request: any) => {
    const tool = (request?.tools ?? []).find((item: any) => item.function?.name?.includes("__"));
    if (tool && !asked) { asked = true; return [{ id: "mcp-call", type: "function", function: { name: tool.function.name, arguments: "{}" } }]; }
    return undefined;
  } });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  const now = new Date().toISOString(); const token = "connector-hang-owner";
  db.insert(people).values({ id: "person-hangowner", displayName: "Sage", role: "owner", avatarSeed: "sage", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  db.insert(sessions).values({ id: "connector-hang-session", personId: "person-hangowner", tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  const headers = { cookie: `session=${token}`, "content-type": "application/json" };

  const hung = addConnector({ name: "hung", transport: { kind: "http", url: "http://localhost:9871/mcp" }, toolAllowlist: [], callTimeoutMs: 400 });
  db.update(mcpConnectors).set({ pins: { hello: "not-a-real-hash" } }).where(eq(mcpConnectors.id, hung.id)).run();
  const good = addConnector({ name: "good", transport: { kind: "http", url: "http://localhost:9872/mcp" }, toolAllowlist: [], callTimeoutMs: 400 });
  await approveConnector(good.id);

  const started = Date.now();
  const first = await app.request("http://localhost/api/turn", { method: "POST", headers, body: JSON.stringify({ surface: "chat", text: "Say hello with the connector." }) });
  const body = JSON.stringify(await first.json());
  expect(first.status).toBe(200);
  expect(Date.now() - started).toBeLessThan(8_000);
  expect(body).toContain("Allow this connector tool");
  const offered = stub.requests().flatMap((r: any) => r.tools ?? []).map((t: any) => t.function?.name as string);
  expect(offered.some((n) => n.includes(good.id.replace(/-/g, "")) || n.includes("hello"))).toBe(true);
  // Every round of the turn (model, policy) reads the list: the hung connector is asked once, not once per read.
  expect(hungListCalls).toBeLessThanOrEqual(1);
});
