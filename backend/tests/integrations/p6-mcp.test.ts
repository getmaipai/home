import { afterAll, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { resetDb } from "../reset-db";
import { app } from "@/app";
import { db } from "@/db";
import { mcpConnectors, people, sessions } from "@/db/schema";
import { __setConnectorDepsForTests, callConnectorTool } from "@/lib/mcp/registry";

// A token-protected fake MCP server (Streamable HTTP, JSON replies). No real service is touched.
const TOKEN = "fake-secret-token-7f3a9c";
let seenAuth: (string | null)[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (req.method !== "POST") return new Response("no", { status: 405 });
    seenAuth.push(req.headers.get("authorization"));
    if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return new Response("unauthorized", { status: 401 });
    const msg = (await req.json()) as { id?: number; method: string; params?: { protocolVersion?: string; name?: string } };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const result = msg.method === "initialize"
      ? { protocolVersion: msg.params?.protocolVersion ?? "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
      : msg.method === "tools/list"
        ? { tools: [{ name: "list_nodes", description: "Lists nodes", inputSchema: { type: "object", properties: {} } }] }
        : { content: [{ type: "text", text: "node-a online" }] };
    return Response.json({ jsonrpc: "2.0", id: msg.id, result });
  },
});

beforeEach(() => { resetDb(); __setConnectorDepsForTests(null); seenAuth = []; });
afterAll(() => { server.stop(true); __setConnectorDepsForTests(null); resetDb(); });

function adminHeaders() {
  const now = new Date().toISOString(); const session = "p6-mcp-owner-session";
  db.insert(people).values({ id: "p6-owner", displayName: "Sage", role: "owner", avatarSeed: "sage", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  db.insert(sessions).values({ id: "p6-session", personId: "p6-owner", tokenHash: createHash("sha256").update(session).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return { cookie: `session=${session}`, "content-type": "application/json" };
}

test("token header sent never leaked", async () => {
  const logged: string[] = [];
  const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  for (const key of Object.keys(originals) as (keyof typeof originals)[]) console[key] = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  const bodies: string[] = [];
  try {
    const headers = adminHeaders();
    const url = `http://127.0.0.1:${server.port}/mcp`;
    const added = await app.request("http://localhost/api/settings/connectors", { method: "POST", headers, body: JSON.stringify({ name: "Fake", transport: { kind: "http", url }, toolAllowlist: [], token: TOKEN }) });
    bodies.push(await added.clone().text());
    expect(added.status, bodies[0]).toBe(201);
    const view = (await added.json()) as { id: string; has_token?: boolean };
    expect(view.has_token).toBe(true);
    const review = await app.request(`http://localhost/api/settings/connectors/${view.id}/review`, { headers });
    bodies.push(await review.clone().text());
    expect(review.status).toBe(200);
    expect(((await review.json()) as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual([`${view.id}__list_nodes`]);
    const approve = await app.request(`http://localhost/api/settings/connectors/${view.id}/approve`, { method: "POST", headers, body: "{}" });
    bodies.push(await approve.text());
    const call = await callConnectorTool(`${view.id}__list_nodes`, {});
    expect(call).toMatchObject({ ok: true, text: "node-a online" });
    const list = await app.request("http://localhost/api/settings/connectors", { headers });
    bodies.push(await list.text());
    // The server saw the token as a header on every request.
    expect(seenAuth.length).toBeGreaterThan(0);
    expect(seenAuth.every((value) => value === `Bearer ${TOKEN}`)).toBe(true);
    // Never in a route response, a log line, or the stored row in the clear.
    for (const body of bodies) expect(body).not.toContain(TOKEN);
    expect(logged.join("\n")).not.toContain(TOKEN);
    expect(JSON.stringify(db.select().from(mcpConnectors).all())).not.toContain(TOKEN);
  } finally { Object.assign(console, originals); }
});

test("preset catalog proxmox", async () => {
  const headers = adminHeaders();
  const res = await app.request("http://localhost/api/settings/connectors/presets", { headers });
  expect(res.status).toBe(200);
  const { presets } = (await res.json()) as { presets: { key: string; read_only: boolean; admin_only: boolean; advanced: boolean; installed: boolean }[] };
  const keys = presets.map((preset) => preset.key);
  expect(keys).toContain("proxmox");
  expect(keys).toContain("other");
  expect(presets.find((preset) => preset.key === "proxmox")).toMatchObject({ read_only: true });
  expect(presets.find((preset) => preset.key === "homeassistant")).toMatchObject({ advanced: true, admin_only: true });
  expect(JSON.stringify(presets)).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
});
