// The per-turn connector list is cached by turn id AND age band: a teen or child never reuses an adult's cached list.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { mcpConnectors } from "@/db/schema";
import { resetDb } from "./reset-db";
import { __setConnectorDepsForTests, addConnector, approveConnector, approvedConnectorTools } from "@/lib/mcp/registry";
import type { ConnectorDeps } from "@/lib/mcp/connector";

const fake: ConnectorDeps = { createClient: () => ({
  async connect() {}, async close() {},
  async listTools() { return { tools: [{ name: "hello", description: "Returns a greeting", inputSchema: { type: "object", properties: {} } }] } as never; },
  async callTool() { return { content: [{ type: "text", text: "Hello" }], isError: false } as never; },
}) };

beforeEach(async () => {
  resetDb(); db.delete(mcpConnectors).run(); __setConnectorDepsForTests(fake);
  const row = addConnector({ name: "fixture", transport: { kind: "http", url: "http://127.0.0.1:12345/mcp" }, toolAllowlist: [] });
  await approveConnector(row.id);
});
afterAll(() => { __setConnectorDepsForTests(null); db.delete(mcpConnectors).run(); resetDb(); });

test("same turn id: adult first then non-adult returns the list then an empty list", async () => {
  expect((await approvedConnectorTools(true, "turn-key-a")).specs).toHaveLength(1);
  expect((await approvedConnectorTools(false, "turn-key-a")).specs).toEqual([]);
});

test("same turn id: non-adult first then adult returns an empty list then the list", async () => {
  expect((await approvedConnectorTools(false, "turn-key-b")).specs).toEqual([]);
  expect((await approvedConnectorTools(true, "turn-key-b")).specs).toHaveLength(1);
});
