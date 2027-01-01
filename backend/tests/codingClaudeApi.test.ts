// D3: the Claude API worker. A stand-in Anthropic answers; the person's key is added by Home at its own door and never reaches the sandbox.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { app } from "@/app";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { TestClient } from "./client";
import { setApiKey, usageSummary } from "@/lib/codingAccounts";
import { __setAnthropicBaseForTests, createClaudeApiAgent, recordClaudeUsage } from "@/lib/codingClaudeApi";
import { setOutsideCredentialCheck, setOutsidePolicyCheck } from "@/lib/codingOutside";
import { outsideRefusalLine } from "@/lib/codingOutsideAdmin";
import { listOutsideSends } from "@/lib/codingOutsideAudit";
import { accountsCredentialCheck } from "@/lib/codingOutsideCredentials";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { createCodingSession, getCodingSession, setWorkerChoice, workerChoiceOf } from "@/lib/codingSessions";
import { registerCodingAgent, submitTurn, turnFinished } from "@/lib/codingTurns";
import { writeLayerRow } from "@/lib/settings";
import type { ExecChunk } from "@/lib/codingSandbox";
import { input, person, settled, startRig } from "./codingRig";
import { fakeAgent } from "./codingFakes";

const KEY = `sk-ant-test-${"a1".repeat(20)}`;
const seen: { path: string; headers: Headers; body: any }[] = [];
let status = 200;
const sse = [
  { type: "message_start", message: { model: "claude-test-big", usage: { input_tokens: 11, cache_read_input_tokens: 7, output_tokens: 1 } } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } },
  { type: "message_delta", usage: { output_tokens: 5 } },
  { type: "message_stop" },
].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
  const path = new URL(req.url).pathname;
  const body = req.method === "POST" ? await req.json() : null;
  seen.push({ path, headers: req.headers, body });
  if (req.headers.get("x-api-key") !== KEY || status !== 200) return new Response(JSON.stringify({ error: { message: "no" } }), { status: status === 200 ? 401 : status });
  if (path === "/v1/models") return Response.json({ data: [
    { id: "claude-test-big", display_name: "Test Big", max_tokens: 16_000, capabilities: { effort: { low: { supported: true }, high: { supported: true } } } },
    { id: "claude-test-small", display_name: "Test Small" },
  ] });
  return new Response(sse, { headers: { "content-type": "text/event-stream" } });
} });

beforeAll(() => __setAnthropicBaseForTests(`http://127.0.0.1:${server.port}`));
afterAll(() => { __setAnthropicBaseForTests(null); server.stop(true); });

let rig: ReturnType<typeof startRig>;
let api: ReturnType<typeof fakeAgent>;
beforeEach(() => {
  rig = startRig(); api = fakeAgent(); seen.length = 0; status = 200;
  registerCodingAgent("claude-api", api.agent);
  setOutsideCredentialCheck(accountsCredentialCheck); setOutsidePolicyCheck(outsideRefusalLine);
  __setAnthropicBaseForTests(`http://127.0.0.1:${server.port}`);
});
afterEach(() => { api.finishAll(); setOutsideCredentialCheck(null); setOutsidePolicyCheck(null); rig.restore(); });

const allowed = (role: "adult" | "teen" = "adult") => { const p = person(role); writeLayerRow(p.id, "coding.person.outside_workers", JSON.stringify(["claude-api"])); return p; };
const call = (key: string, body: object, path = "/v1/messages") => app.request(new URL(`/code/v1/anthropic${path}`, "https://home.example.com"), {
  method: "POST", headers: { "x-api-key": key, "content-type": "application/json", host: "home.example.com" }, body: JSON.stringify(body),
}, { server: { requestIP: () => ({ address: "192.168.64.5", family: "IPv4", port: 1 }) } });
const ask = { model: "coding", max_tokens: 50_000, stream: true, metadata: { user_id: "x" }, messages: [{ role: "user", content: "hi" }] };

/** A claude-api session with a message running, and the session's own key. */
async function running() {
  const a = allowed(); setApiKey(a, "anthropic", KEY);
  const s = createCodingSession(a, input({ worker: "claude-api" }));
  const turn = submitTurn(a, s.id, "build it"); await settled();
  return { a, s, turn, key: mintSessionKeyFor({ personId: a.id, sessionId: s.id })! };
}

describe("starting a Claude API session", () => {
  test("an adult with the worker turned on and a saved key starts one, and it reads as claude_api", async () => {
    const { a, s } = await running();
    expect(getCodingSession(a, s.id)!.agent_kind).toBe("claude_api");
    expect(listOutsideSends({ personId: a.id })[0]).toMatchObject({ worker: "claude-api", provider: "anthropic" });
  });
  test("no key, no admin switch, or a teen: refused, and nothing is sent", () => {
    const a = allowed();
    expect(() => createCodingSession(a, input({ worker: "claude-api" }))).toThrow("Not connected");
    const b = person(); setApiKey(b, "anthropic", KEY);
    expect(() => createCodingSession(b, input({ worker: "claude-api" }))).toThrow("not turned on");
    const teen = allowed("teen"); setApiKey(teen, "anthropic", KEY);
    expect(() => createCodingSession(teen, input({ worker: "claude-api" }))).toThrow(/adults|not allowed/);
    expect(seen).toHaveLength(0);
  });
});

describe("the door at /code/v1/anthropic", () => {
  test("adds the person's key, sets the session's model and effort, keeps the answer and counts the tokens", async () => {
    const { a, s, key } = await running();
    setWorkerChoice(a.id, s.id, { effort: "high" });
    const res = await call(key, ask);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(sse);
    const sent = seen.at(-1)!;
    expect(sent.path).toBe("/v1/messages");
    expect(sent.headers.get("x-api-key")).toBe(KEY);
    expect(sent.headers.get("authorization")).toBeNull();
    expect(sent.body).toEqual({ model: "claude-test-big", messages: ask.messages, stream: true, max_tokens: 16_000, output_config: { effort: "high" } });
    expect(usageSummary(a, {}).agents).toEqual([{ agent: "claude_api", input_tokens: 11, output_tokens: 5, cached_tokens: 7, cost_usd: null }]);
  });
  test("refuses tools that run at Anthropic, fetched links, and drops anything else that would reach out", async () => {
    const { key } = await running();
    expect((await call(key, { ...ask, tools: [{ type: "web_fetch_20250910", name: "web_fetch" }] })).status).toBe(400);
    expect((await call(key, { ...ask, messages: [{ role: "user", content: [{ type: "image", source: { type: "url", url: "https://example.com/x" } }] }] })).status).toBe(400);
    expect(seen.filter((r) => r.path === "/v1/messages")).toHaveLength(0);
    await call(key, { ...ask, mcp_servers: [{ url: "https://example.com" }], container: "c" });
    expect(Object.keys(seen.at(-1)!.body)).not.toContain("mcp_servers");
    expect(Object.keys(seen.at(-1)!.body)).not.toContain("container");
  });
  test("a tool call's own deep input is not taken for a link", async () => {
    const { key } = await running();
    let input: unknown = { source: { type: "url" } };
    for (let i = 0; i < 20; i++) input = { next: input };
    expect((await call(key, { ...ask, messages: [...ask.messages, { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "write", input }] }] })).status).toBe(200);
  });
  test("the picker is told High is the effort when none is picked", async () => {
    const a = allowed(); setApiKey(a, "anthropic", KEY);
    const token = `t-${crypto.randomUUID()}`;
    db.insert(sessions).values({ id: token, personId: a.id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
    const client = new TestClient(); client.setCookieForTests(token);
    expect(((await (await client.get("/api/code/workers/claude-api/options")).json()) as any).current).toEqual({ model: "claude-test-big", effort: "high" });
  });
  test("only a running claude-api session of that person, with the switch still on", async () => {
    const { a, turn, key } = await running();
    const local = createCodingSession(a, input({ title: "Local" }));
    submitTurn(a, local.id, "x"); await settled();
    expect((await call(mintSessionKeyFor({ personId: a.id, sessionId: local.id })!, ask)).status).toBe(403);
    writeLayerRow(a.id, "coding.person.outside_workers", "[]");
    expect((await call(key, ask)).status).toBe(403);
    writeLayerRow(a.id, "coding.person.outside_workers", JSON.stringify(["claude-api"]));
    api.finishAll(); rig.agent.finishAll(); await turnFinished(turn.turn_id);
    expect((await call(key, ask)).status).toBeGreaterThanOrEqual(401);
    expect((await call("maipai_nope", ask)).status).toBe(401);
    expect(seen).toHaveLength(0);
  });
  test("Anthropic's refusal comes back as a plain line with no key in it", async () => {
    const { key } = await running();
    await call(key, ask); status = 429;
    const res = await call(key, ask);
    expect(res.status).toBe(429);
    const text = await res.text();
    expect(text).toContain("at its limit");
    expect(text).not.toContain(KEY);
  });
});

describe("the choice route", () => {
  test("another adult cannot change someone's session", async () => {
    const { s } = await running();
    const other = allowed(); setApiKey(other, "anthropic", KEY);
    const token = `t-${crypto.randomUUID()}`;
    db.insert(sessions).values({ id: token, personId: other.id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
    const client = new TestClient(); client.setCookieForTests(token);
    const res = await client.put(`/api/code/workers/claude-api/sessions/${s.id}/choice`, { effort: "low" }, { origin: "https://localhost" });
    expect(res.status).toBe(404);
    expect(workerChoiceOf(s.id).effort).toBeNull();
  });
});

describe("the agent", () => {
  test("Pi gets Anthropic's wire at Home's door, with the session key and never the person's", async () => {
    const a = allowed(); setApiKey(a, "anthropic", KEY);
    let env: Record<string, string> = {};
    const agent = createClaudeApiAgent({
      gatewayUrl: () => "http://192.168.64.1:8788/code/v1", canMintKeys: () => true, sessionKey: async () => "maipai_session_secret",
      exec: async function* (round): AsyncIterable<ExecChunk> { env = round.env; yield { stream: "stdout", text: `${JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hi" } })}\n` }; yield { exit: 0 }; },
    });
    registerCodingAgent("claude-api", agent);
    const s = createCodingSession(a, input({ worker: "claude-api" }));
    await turnFinished(submitTurn(a, s.id, "say hi").turn_id);
    const models = JSON.parse(env.MAIPAI_MODELS_JSON!);
    expect(models.providers.maipai).toMatchObject({ baseUrl: "http://192.168.64.1:8788/code/v1/anthropic", api: "anthropic-messages", apiKey: "$MAIPAI_KEY" });
    expect(env.MAIPAI_GATEWAY_URL).toBe("http://192.168.64.1:8788/code/v1");
    expect(JSON.stringify(env)).not.toContain(KEY);
    expect(getCodingSession(a, s.id)!.state).toBe("idle");
  });
  test("an unknown count is not invented", () => {
    const a = allowed();
    recordClaudeUsage(a, "csess-abcdef123456", null, { model: "claude-test-big", input: 0, output: 0, cached: 0 });
    expect(usageSummary(a, {}).agents).toEqual([]);
  });
});
