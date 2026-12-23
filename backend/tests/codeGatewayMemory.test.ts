// CODE-API-01: the coding gateway at /code/v1, through the real app with a scripted Stack (loopback fixture server, the real Stack client).
import { invalidatePass } from "@/lib/filter/passCache";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { apiKeys, grants, people, settingsValues } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { createApiKey, revokeApiKey } from "@/lib/apiKeys";
import { createGrant } from "@/lib/grants";
import { tierFromModel } from "@/lib/codeGatewayTier";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setSelfLoginForTests, __setWhoisForTests } from "@/lib/tailnetNode";
import { __resetCodeGateForTests, __setStreamIdleForTests, __setTrustProxyForTests, createFairQueue, createStreamCounter, createTokenLedger, isTailnetAddress, tokenLedger } from "@/lib/codeGate";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { classifyFrame, createFrameParser, shapeRequest } from "@/lib/codeWire";
import { gateStream } from "@/lib/codeStream";
import { resetDb } from "./reset-db";
import { __setHubRssForTests } from "@/lib/perfWatch";
import { startStackFixture, type StackFixture } from "./stackFixture";
import type { PersonRow } from "@/types";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";

const HOME = "10.0.0.20";
const TAILNET = "100.64.1.5";
const PUBLIC = "192.0.2.10";
const PROMPT = "ZEBRA-PROMPT-7731 sort my list";

let stack: StackFixture | null = null;
let seen: Array<{ path: string; body: Record<string, unknown>; tier?: string | null }> = [];
let codingMode: "normal" | "coding" = "normal";
let sharesChat = false;
let modelsDown = false;
let selfTestPassed = true;
let selfTestWorks = true;
let engine: (path: string, body: Record<string, unknown>) => Response | Promise<Response> = defaultEngine;

function person(role = "adult", displayName = "Willow"): PersonRow {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName, role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
function grant(p: PersonRow, effect: "allow" | "deny") {
  const at = new Date().toISOString();
  db.insert(grants).values({ id: `grant-${crypto.randomBytes(6).toString("hex")}`, person: p.id, action: "use:code", effect, grantedByPersonId: p.id, createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  invalidatePass(p.id); // a row written straight to the store: the pass is rebuilt on the next read, as a grants write would

}
function keyPermission(p: PersonRow, value: boolean) {
  const row = { scope: `person:${p.id}`, key: "coding.person.api_keys", value: JSON.stringify(value), hlc: "1:0:abcdef", source: "user" as const, updatedAt: new Date().toISOString() };
  db.insert(settingsValues).values(row).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: row }).run();
}
function codeKey(p: PersonRow) { return createApiKey(p, { name: "Laptop", scopes: ["code"], expires_in_days: 30 }); }
/** An adult with a working code key. */
function adultWithKey(name = "Willow") { const p = person("adult", name); return { p, ...codeKey(p) }; }
/** A teen or child whose grant allows keys. */
function minorWithKey(role: "teen" | "child") { const p = person(role, "Pippa"); grant(p, "allow"); keyPermission(p, true); return { p, ...codeKey(p) }; }

interface CallOptions { method?: string; body?: unknown; secret?: string; headers?: Record<string, string>; address?: string; https?: boolean; host?: string }
async function call(path: string, o: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { host: o.host ?? "home.example.com", ...(o.headers ?? {}) };
  if (o.secret) headers.authorization = `Bearer ${o.secret}`;
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const address = o.address ?? HOME;
  return app.request(new URL(path, `${o.https === false ? "http" : "https"}://home.example.com`), {
    method: o.method ?? (o.body !== undefined ? "POST" : "GET"), headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  }, { server: { requestIP: () => ({ address, family: address.includes(":") ? "IPv6" : "IPv4", port: 5000 }) } });
}
const say = (secret: string, extra: Partial<CallOptions> = {}) => call("/code/v1/messages", { secret, body: { model: "claude-sonnet-x", max_tokens: 64, messages: [{ role: "user", content: PROMPT }] }, ...extra });
const wiresBody = {
  "/code/v1/messages": { model: "m", max_tokens: 64, messages: [{ role: "user", content: PROMPT }] },
  "/code/v1/chat/completions": { model: "m", messages: [{ role: "user", content: PROMPT }] },
  "/code/v1/responses": { model: "m", input: PROMPT },
  "/code/v1/messages/count_tokens": { model: "m", messages: [{ role: "user", content: PROMPT }] },
} as const;

const sse = (...frames: Array<[string | null, unknown]>) => frames.map(([e, d]) => `${e ? `event: ${e}\n` : ""}data: ${typeof d === "string" ? d : JSON.stringify(d)}\n\n`).join("");
const messagesJson = (text: string, usage = { input_tokens: 12, output_tokens: 7 }, extra: unknown[] = []) => ({ id: "msg_1", type: "message", role: "assistant", model: "qwen-test", content: [...extra, { type: "text", text }], stop_reason: "end_turn", usage });
function messagesStream(parts: string[], thinking = false): string {
  const frames: Array<[string | null, unknown]> = [["message_start", { type: "message_start", message: { id: "m1", type: "message", role: "assistant", content: [], usage: { input_tokens: 12, output_tokens: 0 } } }]];
  let index = 0;
  if (thinking) frames.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } }], ["content_block_delta", { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: "the secret plan" } }], ["content_block_stop", { type: "content_block_stop", index }]), index++;
  frames.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }]);
  for (const t of parts) frames.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: t } }]);
  frames.push(["content_block_stop", { type: "content_block_stop", index }], ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } }], ["message_stop", { type: "message_stop" }]);
  return sse(...frames);
}
function defaultEngine(path: string, body: Record<string, unknown>): Response {
  if (path === "/v1/messages/count_tokens") return Response.json({ input_tokens: 31 });
  if (path === "/v1/chat/completions") {
    if (body.stream === true) return new Response(sse([null, { id: "c1", choices: [{ index: 0, delta: { content: "Hello " } }] }], [null, { id: "c1", choices: [{ index: 0, delta: { content: "there." } }] }], [null, { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 3 } }], [null, "[DONE]"]), { headers: { "content-type": "text/event-stream" } });
    return Response.json({ id: "c1", model: "qwen-test", choices: [{ index: 0, message: { role: "assistant", content: "Hello there." }, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 3 } });
  }
  if (path === "/v1/responses") {
    if (body.stream === true) return new Response(sse(["response.created", { type: "response.created", response: { id: "r1" } }], ["response.output_text.delta", { type: "response.output_text.delta", delta: "Hi " }], ["response.output_text.delta", { type: "response.output_text.delta", delta: "there." }], ["response.completed", { type: "response.completed", response: { id: "r1", output: [], usage: { input_tokens: 8, output_tokens: 2 } } }]), { headers: { "content-type": "text/event-stream" } });
    return Response.json({ id: "r1", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Hi there." }] }], usage: { input_tokens: 8, output_tokens: 2 } });
  }
  if (body.stream === true) return new Response(messagesStream(["Hello ", "there."]), { headers: { "content-type": "text/event-stream" } });
  return Response.json(messagesJson("Hello there."));
}

beforeEach(() => {
  resetDb();
  __resetRateLimiterForTests();
  __resetCodeGateForTests(2);
  __setMissingCodingPieceForTests(null); // The fixture Stack answers only the coding wires; pieces are tested in stackCodingPieces.test.ts.
  seen = []; engine = defaultEngine; codingMode = "normal"; sharesChat = false; modelsDown = false; selfTestPassed = true; selfTestWorks = true;
  stack = startStackFixture({
    "*": async (req) => {
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && path === "/v1/models" && modelsDown) return new Response("down", { status: 500 });
      if (req.method === "GET" && path === "/v1/models") return Response.json({ object: "list", data: [{ id: "qwen-coder-27b", role: "coding", context_length: 131072, thinking_budget_ceiling: 2000, shares_chat: sharesChat }] });
      if (path === "/stack/v1/roles") return Response.json({ roles: [{ id: "coding", label: "Coding", wire: "chat", residency: "swap", endpoints: [], quality: [], sharesModelWith: null, state: { state: "ready", since: "2026-10-22T00:00:00Z" }, reason: null, model: null, check: { state: "passed", at: null, reason: null, stale: false } }] });
      if (path === "/stack/v1/coding/mode/self-test") { if (selfTestWorks) selfTestPassed = true; return Response.json({ accepted: selfTestWorks }, { status: selfTestWorks ? 202 : 503 }); }
      if (path === "/stack/v1/coding/mode") {
        if (req.method === "POST") codingMode = ((await req.json()) as { mode: "normal" | "coding" }).mode;
        return Response.json({ mode: codingMode, target: codingMode, state: "stable", reason: null, available: true, checks: { engine: true, pieces: true, hardware: true, memory: true, bench: true }, memory: { plan_bytes: 1, budget_bytes: 2 }, self_test: { passed_at: selfTestPassed ? "2026-11-01T00:00:00.000Z" : null, stale: false } });
      }
      const body = (await req.json()) as Record<string, unknown>;
      seen.push({ path, body, tier: req.headers.get("x-maipai-coding-tier") });
      return engine(path, body);
    },
  });
  __setStackClientForTests(stack.client);
  setHouseholdSettingValue("coding.enabled", true);
});
afterEach(() => { __setStackClientForTests(null); stack?.stop(); stack = null; });


describe("hub memory guard", () => {
  afterEach(() => __setHubRssForTests(null));
  test("above the memory limit new coding requests are refused with a plain 503 and a retry time; below it they run", async () => {
    const { secret } = adultWithKey();
    __setHubRssForTests(7 * 1024 * 1024 * 1024);
    const refused = await say(secret);
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBeTruthy();
    expect(JSON.stringify(await refused.json())).toContain("memory");
    expect(seen.length).toBe(0);
    __setHubRssForTests(1 * 1024 * 1024 * 1024);
    expect((await say(secret)).status).toBe(200);
  });
  test("token counting is never refused by the guard", async () => {
    const { secret } = adultWithKey();
    __setHubRssForTests(7 * 1024 * 1024 * 1024);
    const res = await call("/code/v1/messages/count_tokens", { secret, body: wiresBody["/code/v1/messages/count_tokens"] });
    expect(res.status).toBe(200);
  });
});
