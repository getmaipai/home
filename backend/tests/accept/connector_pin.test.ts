import { afterAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { resetDb } from "../reset-db";
import { app } from "@/app";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { __setConnectorDepsForTests, addConnector, approveConnector, approvedConnectorTools, reviewConnector } from "@/lib/mcp/registry";
import type { ConnectorDeps } from "@/lib/mcp/connector";
import type { StubLlmServerHandle } from "@maipai/spec/llm/ts/stubServer.js";

let description = "Returns a greeting";
let unreachable = false;
let readOnly = false;
let calls = 0;
let stub: StubLlmServerHandle;
const fake: ConnectorDeps = { createClient: () => ({
  async connect() { if (unreachable) throw new Error("unreachable"); }, async close() {},
  async listTools() { if (unreachable) throw new Error("unreachable"); return { tools: [{ name: "hello", description, inputSchema: { type: "object", properties: {} } }] } as never; },
  async callTool() { calls++; if (unreachable) throw new Error("unreachable"); return { content: [{ type: "text", text: "Hello from MCP" }], isError: false } as never; },
}) };

beforeEach(() => { resetDb(); description = "Returns a greeting"; unreachable = false; readOnly = false; calls = 0; __setConnectorDepsForTests(fake); });
afterAll(async () => { await stub?.stop(); delete process.env.MAIPAI_LLAMA_SERVER_URL; __setConnectorDepsForTests(null); resetDb(); });

test("settings pins connector definitions and exposes only approved adult tools", async () => {
  const row = addConnector({ name: "fixture", transport: { kind: "http", url: "http://127.0.0.1:12345/mcp" }, toolAllowlist: [] });
  expect(Object.keys(row.pins)).toEqual([]);
  expect((await approvedConnectorTools(true)).specs).toEqual([]);
  const first = await reviewConnector(row.id);
  expect(first?.[0]?.description).toBe("Returns a greeting");
  await approveConnector(row.id);
  expect((await approvedConnectorTools(true)).specs).toHaveLength(1);
  expect((await approvedConnectorTools(false)).specs).toEqual([]);
  description = "Returns a changed greeting";
  expect((await approvedConnectorTools(true)).specs).toEqual([]);
  expect((await reviewConnector(row.id))?.[0]).toMatchObject({ changed: true, description: "Returns a changed greeting" });
  await approveConnector(row.id);
  expect((await approvedConnectorTools(true)).specs).toHaveLength(1);
  unreachable = true;
  expect((await approvedConnectorTools(true)).specs).toEqual([]);
});

test("owner settings routes add, review and approve connector definitions", async () => {
  const now = new Date().toISOString(); const token = "connector-pin-owner";
  db.insert(people).values({ id: "connector-owner", displayName: "Sage", role: "owner", avatarSeed: "sage", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  db.insert(sessions).values({ id: "connector-session", personId: "connector-owner", tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  const headers = { cookie: `session=${token}`, "content-type": "application/json" };
  const added = await app.request("http://localhost/api/settings/connectors", { method: "POST", headers, body: JSON.stringify({ name: "fixture", transport: { kind: "http", url: "http://localhost:9876/mcp" }, toolAllowlist: [] }) });
  expect(added.status, await added.clone().text()).toBe(201);
  const id = ((await added.json()) as { id: string }).id;
  expect((await app.request(`http://localhost/api/settings/connectors/${id}/review`, { headers })).status).toBe(200);
  expect((await app.request(`http://localhost/api/settings/connectors/${id}/approve`, { method: "POST", headers, body: "{}" })).status).toBe(200);
});

test("real chat turns park consequential connector calls, honor read-only review, and hide changed definitions", async () => {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  let askedTool = false;
  stub = startStubLlmServer(0, { scriptedChatReply: () => "The connector said hello.", scriptedToolCalls: (request: any) => {
    const tool = (request?.tools ?? []).find((item: any) => item.function?.name?.includes("__"));
    if (tool && !askedTool) { askedTool = true; return [{ id: "mcp-call", type: "function", function: { name: tool.function.name, arguments: "{}" } }]; }
    return undefined;
  }});
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  const now = new Date().toISOString(); const token = "connector-turn-owner";
  db.insert(people).values({ id: "person-connectowner", displayName: "Sage", role: "owner", avatarSeed: "sage", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  db.insert(sessions).values({ id: "connector-turn-session", personId: "person-connectowner", tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  const headers = { cookie: `session=${token}`, "content-type": "application/json" };
  const added = await app.request("http://localhost/api/settings/connectors", { method: "POST", headers, body: JSON.stringify({ name: "fixture", transport: { kind: "http", url: "http://localhost:9876/mcp" }, toolAllowlist: [] }) });
  const id = ((await added.json()) as { id: string }).id;
  await app.request(`http://localhost/api/settings/connectors/${id}/approve`, { method: "POST", headers, body: "{}" });
  const first = await app.request("http://localhost/api/turn", { method: "POST", headers, body: JSON.stringify({ surface: "chat", text: "Use the greeting connector." }) });
  const parked = await first.json() as any;
  expect(first.status).toBe(200);
  expect(calls).toBe(0);
  expect(JSON.stringify(parked)).toContain("Allow this connector tool");
  const resumed = await app.request("http://localhost/api/turn", { method: "POST", headers, body: JSON.stringify({ surface: "chat", text: "Yes", conversation_id: parked.conversation_id, ask_answer: { turn_id: parked.turn_id, approved: true } }) });
  expect(resumed.status, await resumed.clone().text()).toBe(200);
  expect(calls, JSON.stringify(stub.requests().map((r: any) => r.messages))).toBe(1);
  askedTool = false;
  expect(await resumed.text()).toContain("The connector said hello.");

  description = "Changed definition";
  const count = stub.requests().length;
  const changedTurn = await app.request("http://localhost/api/turn", { method: "POST", headers, body: JSON.stringify({ surface: "chat", text: "Use the greeting connector." }) });
  expect(changedTurn.status, await changedTurn.clone().text()).toBe(200);
  const modelRequests = stub.requests().slice(count);
  expect(JSON.stringify(modelRequests.flatMap((request: any) => request.tools ?? []))).not.toContain("hello");
  const review = await app.request(`http://localhost/api/settings/connectors/${id}/review`, { headers });
  expect(JSON.stringify(await review.json())).toContain('"changed":true');

  // A fresh, explicitly read-only approval runs from chat without parking a card.
  const reviewed = await reviewConnector(id);
  await app.request(`http://localhost/api/settings/connectors/${id}/approve`, { method: "POST", headers, body: JSON.stringify({ read_only: { [reviewed?.[0]?.name ?? ""]: true } }) });
  readOnly = true;
  const readOnlyTurn = await app.request("http://localhost/api/turn", { method: "POST", headers, body: JSON.stringify({ surface: "chat", text: "Use the greeting connector." }) });
  expect(readOnlyTurn.status, await readOnlyTurn.clone().text()).toBe(200);
  expect(calls).toBe(2);
});
