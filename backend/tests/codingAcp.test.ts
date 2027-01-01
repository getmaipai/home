import { accountsCredentialCheck } from "@/lib/codingOutsideCredentials";
// P2-T3 stage B: the ACP client against a stub adapter process, the update mapping, and the routing rules from the spikes (Pi stays off ACP).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { db } from "@/db";
import { people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests, registerQueueProvider } from "@/lib/jobs/householdQueue";
import { createCodingSession } from "@/lib/codingSessions";
import { listCodingEvents } from "@/lib/codingEvents";
import { listCodingMessages } from "@/lib/codingTranscript";
import { codingQueueProvider, __resetCodingTurnsForTests, registerCodingAgent, setCodingRuntime, submitTurn, turnFinished, runsOnForWorker } from "@/lib/codingTurns";
import { CodingEventBody } from "@maipai/spec/gen/ts/coding-event-body.js";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { acpChoicesOf, contextMeterOf } from "@/lib/codingOutside";
import { CodingTurnError } from "@/lib/codingTurns";
import { mcpServersFor, limitsOfUpdate, adapterEnv, ACP_ADAPTERS, ACP_WORKERS, MCP_PASSTHROUGH_WORKERS, PI_RPC_WORKERS, acpLaunchFor, createAcpAgent, mapAcpUpdate, optionFor, permissionRequestOf, usageOfResponse, usesAcp } from "@/lib/codingAcp";
import type { CodingHost, CodingStreamEvent, PermissionRequest } from "@/lib/codingBridge";
import { resetDb } from "./reset-db";
import { fakeSandbox } from "./codingFakes";
import { __resetWatchdogForTests, __setWatchClockForTests } from "@/lib/codingWatchdog";
import { setOutsideCredentialCheck } from "@/lib/codingOutside";
import type { PersonRow } from "@/types";

const STUB = join(import.meta.dir, "fixtures", "acp-stub.mjs");
const stubLaunch = () => ({ cmd: process.execPath, args: [STUB] });

describe("routing: Pi stays off ACP (spike table)", () => {
  test("only claude-code and codex run through ACP; local and claude-api stay on the Pi rpc path and keep Home's own approvals", () => {
    expect([...ACP_WORKERS].sort()).toEqual(["claude-code", "codex"]);
    expect([...PI_RPC_WORKERS].sort()).toEqual(["claude-api", "local"]);
    for (const w of PI_RPC_WORKERS) expect(usesAcp(w)).toBe(false);
    for (const w of ACP_WORKERS) expect(usesAcp(w)).toBe(true);
  });
  test("adapters are pinned to the exact versions the spikes passed on, under the maintained package names", () => {
    expect(ACP_ADAPTERS["claude-code"]).toMatchObject({ pkg: "@agentclientprotocol/claude-agent-acp", version: "0.119.2" });
    expect(ACP_ADAPTERS.codex).toMatchObject({ pkg: "@agentclientprotocol/codex-acp", version: "2.18.0" });
    expect(acpLaunchFor("codex", "/opt/acp").cmd).toBe("/opt/acp/node_modules/.bin/codex-acp");
  });
  test("the local sub-session tool reaches outside agents only through MCP passthrough: Codex and Claude Code, never Pi", () => {
    expect([...MCP_PASSTHROUGH_WORKERS].sort()).toEqual(["claude-code", "codex"]);
    expect(MCP_PASSTHROUGH_WORKERS).not.toContain("local"); expect(MCP_PASSTHROUGH_WORKERS).not.toContain("claude-api");
  });
  test("a Pi-style response gives context only: no per-turn usage, and the context meter update maps to no usage event", () => {
    expect(usageOfResponse({ stopReason: "end_turn" })).toBeNull();
    expect(mapAcpUpdate({ sessionUpdate: "usage_update", used: 10, size: 100 })).toEqual([]);
  });
  test("routing ids map to lanes: outside workers are external", () => { for (const w of ACP_WORKERS) expect(runsOnForWorker(w)).toBe("external"); });
});

describe("mapAcpUpdate", () => {
  test("text, reasoning, tools, plans; history replay and unknown kinds are dropped", () => {
    const open = new Set<string>();
    expect(mapAcpUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } }, open)).toEqual([{ kind: "text_delta", detail: { text: "hi", channel: "answer" } }]);
    expect(mapAcpUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } }, open)[0]!.detail.channel).toBe("reasoning");
    expect(mapAcpUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "old" } }, open)).toEqual([]);
    const start = mapAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Run ls", kind: "execute", rawInput: { command: "ls" } }, open);
    expect(start).toEqual([{ kind: "tool_start", detail: { tool_call_id: "t1", name: "execute", title: "Run ls", input: { command: "ls" } } }]);
    expect(mapAcpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress" }, open)).toEqual([]);
    const end = mapAcpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed", content: [{ type: "content", content: { type: "text", text: "boom" } }] }, open);
    expect(end).toEqual([{ kind: "tool_end", detail: { tool_call_id: "t1", status: "error", output: "boom" } }]);
    expect(mapAcpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }, open)).toEqual([]);
    expect(mapAcpUpdate({ sessionUpdate: "plan", entries: [{ content: "a", status: "in_progress" }, { content: "b", status: "weird" }] })[0]).toEqual({ kind: "plan_update", detail: { entries: [{ text: "a", status: "in_progress" }, { text: "b", status: "pending" }] } });
  });
  test("usage from a prompt response", () => {
    expect(usageOfResponse({ usage: { inputTokens: 20, outputTokens: 10, cachedReadTokens: 5 } })).toEqual({ input_tokens: 20, output_tokens: 10, cached_tokens: 5 });
  });
});

describe("Claude Code fields (real adapter spike, 2026-12-26)", () => {
  test("the Agent tool is a helper: helper_start, its own tool calls carry the helper id, the handback is hidden, helper_end carries the result", () => {
    const open = new Set<string>();
    expect(mapAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "h1", title: "Explore", kind: "think", rawInput: { description: "look around" }, _meta: { claudeCode: { toolName: "Agent" } } }, open)).toEqual([{ kind: "helper_start", detail: { helper_id: "h1", name: "Explore", task: "look around" } }]);
    expect(mapAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "c1", title: "Read a.ts", kind: "read", _meta: { claudeCode: { toolName: "Read", parentToolUseId: "h1" } } }, open)).toEqual([{ kind: "tool_start", detail: { tool_call_id: "c1", name: "read", title: "Read a.ts", helper_id: "h1" } }]);
    expect(mapAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "hb", kind: "other", _meta: { claudeCode: { toolName: "SubagentHandback" } } }, open)).toEqual([]);
    expect(mapAcpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "hb", status: "completed" }, open)).toEqual([]);
    expect(mapAcpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "h1", status: "completed", content: [{ type: "content", content: { type: "text", text: "found two files" } }] }, open)).toEqual([{ kind: "helper_end", detail: { helper_id: "h1", status: "done", summary: "found two files" } }]);
  });
  test("limits come from the rate limit meta, as percent and an ISO time; absent means none", () => {
    expect(limitsOfUpdate({ sessionUpdate: "usage_update", used: 1, size: 2, _meta: { "_claude/rateLimit": { unifiedWindows: { seven_day: { utilization: 0.23, resetsAt: 1798304400 } } } } })).toEqual([{ window: "seven_day", used_percent: 23, resets_at: new Date(1798304400 * 1000).toISOString() }]);
    expect(limitsOfUpdate({ sessionUpdate: "usage_update", used: 1, size: 2 })).toEqual([]);
    expect(limitsOfUpdate({ sessionUpdate: "usage_update", _meta: { "_claude/rateLimit": { unifiedWindows: { seven_day: { utilization: 3 } } } } })[0]!.used_percent).toBe(100);
  });
  test("a turn starts Claude Code in default permission mode, reports a helper and the limits with the usage, and hides limits when none came", async () => {
    const h = host(); await run(mk("p1", { worker: "claude-code", store: { get: () => null, set: () => undefined } }), "csess-aaaaaa", "helper limits", h.h);
    expect(String(h.streamed[0]!.detail.text)).toContain("mode=default");
    expect(h.streamed.map((e) => e.kind)).toEqual(expect.arrayContaining(["helper_start", "helper_end"]));
    const usage = h.streamed.find((e) => e.kind === "usage")!;
    expect(usage.detail.limits).toEqual([{ window: "seven_day", used_percent: 23, resets_at: new Date(1798304400 * 1000).toISOString() }]);
    expect(usage.detail.cost_usd).toBeUndefined(); // a subscription login reports no cost
    const h2 = host(); await run(mk("p1", { worker: "claude-code", store: { get: () => null, set: () => undefined } }), "csess-aaaaaa", "plain", h2.h);
    expect(h2.streamed.find((e) => e.kind === "usage")!.detail.limits).toBeUndefined();
    const h3 = host(); await run(mk("p1", { worker: "codex", store: { get: () => null, set: () => undefined } }), "csess-aaaaaa", "plain", h3.h);
    expect(String(h3.streamed[0]!.detail.text)).toContain("mode=none");
  });
  test("every streamed body of these mappings validates against the spec", async () => {
    const h = host(); await run(mk("p1", { worker: "claude-code", store: { get: () => null, set: () => undefined } }), "csess-aaaaaa", "helper limits", h.h);
    for (const e of h.streamed) expect(CodingEventBody.safeParse(e).success).toBe(true);
  });
});

describe("generic seams for the worker sessions", () => {
  const nostore = { get: () => null, set: () => undefined };
  test("1: per-worker hooks run: onSessionReady with the client and id, afterPrompt with the response, mapError first", async () => {
    const seen: string[] = [];
    const agent = mk("p1", { store: nostore, hooks: { onSessionReady: (_c, id) => { seen.push(`ready:${id}`); }, afterPrompt: (_c, r) => { seen.push(`after:${r.stopReason}`); } } });
    await run(agent, "csess-aaaaaa", "plain", host().h);
    expect(seen).toEqual(["ready:stub-1", "after:end_turn"]);
    const mapped = mk("p1", { store: nostore, hooks: { mapError: () => new CodingTurnError("outside_version") } });
    await expect(run(mapped, "csess-aaaaaa", "auth", host().h)).rejects.toMatchObject({ reason: "outside_version" });
  });
  test("2: the offered models and efforts are read from the session, and the person's choice is applied at start and again when it changes mid-session", async () => {
    let choice: { model?: string; effort?: string } = { model: "m-big", effort: "high" };
    const store = new Map<string, string>(); const s = { get: (_p: string, id: string) => store.get(id) ?? null, set: (_p: string, id: string, v: string) => { store.set(id, v); } };
    const agent = mk("p1", { store: s, choices: () => choice });
    const h = host(); await run(agent, "csess-aaaaaa", "report", h.h);
    expect(h.streamed.map((e) => String(e.detail.text ?? "")).join("")).toContain("model=m-big effort=reasoning_effort=high");
    expect(acpChoicesOf("csess-aaaaaa")).toEqual({ models: [{ id: "m-fast", name: "Fast" }, { id: "m-big", name: "Big" }], efforts: [{ id: "reasoning_effort", values: ["low", "high"] }] });
    choice = { model: "m-fast", effort: "low" };
    const h2 = host(); await run(agent, "csess-aaaaaa", "report", h2.h);
    expect(h2.streamed.map((e) => String(e.detail.text ?? "")).join("")).toContain("model=m-fast effort=reasoning_effort=low");
  });
  test("3: usage_update used/size becomes a context meter for the session, not a usage event", async () => {
    const h = host(); await run(mk("p1", { store: nostore }), "csess-aaaaaa", "meter", h.h);
    expect(contextMeterOf("csess-aaaaaa")).toEqual({ used: 4200, size: 100000 });
    expect(h.streamed.filter((e) => e.kind === "usage").every((e) => e.detail.input_tokens !== 4200)).toBe(true);
  });
  test("4: a diff block on a tool update records the file as written and says what changed", async () => {
    const emitted: unknown[] = []; const h = host(); const hh = { ...h.h, emit: (e: unknown) => { emitted.push(e); } } as CodingHost;
    await run(mk("p1", { store: nostore }), "csess-aaaaaa", "diff", hh);
    expect(emitted.filter((e) => JSON.stringify(e) === JSON.stringify({ kind: "file_write", path: "a.ts" }))).toHaveLength(1);
    // a pending call that already carries a diff is not a write yet
    const pending: unknown[] = []; const none = { ...host().h, emit: (e: unknown) => { pending.push(e); } } as CodingHost;
    void none; expect(mapAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "p1", kind: "edit", status: "pending", content: [{ type: "diff", path: "b.ts", newText: "x" }] }, new Set())[0]!.kind).toBe("tool_start");
    expect(String(h.streamed.find((e) => e.kind === "tool_end")!.detail.output)).toContain("a.ts (+2 -1)");
  });
  test("limits alone still make a usage event; a terminal Agent call closes its helper at once", async () => {
    expect(mapAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "h9", title: "Explore", kind: "think", status: "completed", _meta: { claudeCode: { toolName: "Agent" } } }, new Set()).map((e) => e.kind)).toEqual(["helper_start", "helper_end"]);
    const h = host(); await run(mk("p1", { worker: "claude-code", store: nostore }), "csess-aaaaaa", "limits nousage", h.h);
    const usage = h.streamed.find((e) => e.kind === "usage")!; expect(usage.detail.limits).toHaveLength(1); expect(usage.detail.input_tokens).toBe(0);
  });
  test("2b: the choice is sent again on a later turn, since each turn is a fresh adapter process", async () => {
    const store = new Map<string, string>(); const s = { get: (_p: string, id: string) => store.get(id) ?? null, set: (_p: string, id: string, v: string) => { store.set(id, v); } };
    const agent = mk("p1", { store: s, choices: () => ({ model: "m-big" }) });
    await run(agent, "csess-aaaaaa", "plain", host().h);
    const h = host(); await run(agent, "csess-aaaaaa", "report", h.h);
    expect(h.streamed.map((e) => String(e.detail.text ?? "")).join("")).toContain("model=m-big");
  });
  test("5: an ask offers allow once, allow for this session and deny; the answer still goes back as allow_once or reject_once", async () => {
    const h = host(); await run(mk("p1", { store: nostore }), "csess-aaaaaa", "ask", h.h);
    expect((h.streamed.find((e) => e.kind === "approval_ask")!.detail.options as { id: string }[]).map((o) => o.id)).toEqual(["allow", "allow_session", "reject"]);
  });
  test("6: Home's MCP server is offered to Claude Code and Codex only; any other worker gets none", async () => {
    const servers = () => [{ name: "home", command: "node", args: ["shim.js"], env: [] }];
    const h = host(); await run(mk("p1", { store: nostore, mcpServers: servers }), "csess-aaaaaa", "report", h.h);
    expect(h.streamed.map((e) => String(e.detail.text ?? "")).join("")).toContain("mcp=1");
    expect(mcpServersFor("local", servers as never, { personId: "p", sessionId: "s" })).toEqual([]);
    expect(mcpServersFor("claude-api", servers as never, { personId: "p", sessionId: "s" })).toEqual([]);
    expect(mcpServersFor("codex", servers as never, { personId: "p", sessionId: "s" })).toHaveLength(1);
  });
  test("8: a quota, an old adapter and no network each end in their own plain sentence", async () => {
    for (const [prompt, reason] of [["quota", "outside_quota"], ["oldversion", "outside_version"], ["netdown", "outside_network"]] as const) {
      await expect(run(mk("p1", { store: nostore }), "csess-aaaaaa", prompt, host().h)).rejects.toMatchObject({ reason });
      expect(codingFailureLine(reason)).not.toBe(codingFailureLine("nonsense"));
    }
    expect(codingFailureLine("outside_quota")).toMatch(/limit.*Retry/);
  });
});

describe("permission asks go through Home's brake", () => {
  const options = [{ optionId: "a1", kind: "allow_once" }, { optionId: "a2", kind: "allow_always" }, { optionId: "r1", kind: "reject_once" }];
  test("kind decides the effect; a yes is allow_once, a no is reject_once, allow_always is never chosen", () => {
    expect(permissionRequestOf({ toolCall: { kind: "execute", rawInput: { command: "rm -rf x" } }, options })).toEqual({ effect: "command", detail: { command: "rm -rf x" } });
    expect(permissionRequestOf({ toolCall: { kind: "edit", rawInput: { path: "a.ts" } }, options }).effect).toBe("file_write");
    expect(permissionRequestOf({ toolCall: { kind: "mystery", title: "x" }, options }).effect).toBe("command");
    expect(optionFor(options, true)).toBe("a1"); expect(optionFor(options, false)).toBe("r1");
    expect(optionFor([{ optionId: "a2", kind: "allow_always" }], true)).toBeNull();
  });
});

function person(role: "adult" | "child" = "adult"): PersonRow {
  const id = newPersonId(); const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: "Willow", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}
function host(answer: "allow" | "deny" = "allow") {
  const streamed: CodingStreamEvent[] = []; const asked: PermissionRequest[] = [];
  const h: CodingHost = { emit: () => undefined, stream: (e) => streamed.push(e), permit: async (r) => { asked.push(r); await new Promise((res) => setTimeout(res, 15)); return answer; } };
  return { h, streamed, asked };
}
const run = (agent: ReturnType<typeof createAcpAgent>, sessionId: string, message: string, h: CodingHost, signal = new AbortController().signal) => agent.runTurn({ sessionId, turnId: "turn-1", tier: "standard", message, signal, host: h });
const mk = (personId: string, over: Partial<Parameters<typeof createAcpAgent>[0]> = {}) => createAcpAgent({ worker: "codex", launch: stubLaunch, workspaceOf: () => mkdtempSync(join(tmpdir(), "acp-ws-")), personOf: () => personId, mayUseOutside: () => true, ...over });

describe("the ACP agent against a stub adapter", () => {
  test("a turn streams text, a tool and a plan, and reports usage", async () => {
    const h = host(); const store = new Map<string, string>();
    const agent = mk("p1", { store: { get: (p, s) => store.get(s) ?? null, set: (p, s, id) => { store.set(s, id); } } });
    const result = await run(agent, "csess-aaaaaa", "plain", h.h);
    expect(h.streamed.map((e) => e.kind)).toEqual(["text_delta", "plan_update", "usage"]);
    expect(h.streamed[0]!.detail.text).toBe("via new mode=none ");
    expect(result.usage).toEqual({ input_tokens: 20, output_tokens: 10 });
    expect(store.get("csess-aaaaaa")).toBe("stub-1");
  });
  test("a response with no usage records none", async () => {
    const h = host(); await run(mk("p1", { store: { get: () => null, set: () => undefined } }), "csess-aaaaaa", "nousage", h.h);
    expect(h.streamed.map((e) => e.kind)).not.toContain("usage");
  });
  test("the second turn resumes by the stored session id (session/load); replayed history is not shown", async () => {
    const store = new Map<string, string>(); const s = { get: (p: string, id: string) => store.get(id) ?? null, set: (p: string, id: string, v: string) => { store.set(id, v); } };
    const agent = mk("p1", { store: s });
    await run(agent, "csess-aaaaaa", "plain", host().h);
    const h = host(); await run(agent, "csess-aaaaaa", "plain", h.h);
    expect(h.streamed[0]!.detail.text).toBe("via load mode=none ");
    expect(h.streamed.some((e) => e.kind === "text_delta" && String(e.detail.text) === "old")).toBe(false);
    expect(JSON.stringify(h.streamed)).not.toContain("OLD ANSWER"); expect(h.streamed.some((e) => e.kind === "tool_start")).toBe(false);
  });
  test("a stored session the adapter no longer has starts a new one and remembers it", async () => {
    const store = new Map<string, string>([["csess-aaaaaa", "gone"]]); const h = host();
    await run(mk("p1", { store: { get: (p, id) => store.get(id) ?? null, set: (p, id, v) => { store.set(id, v); } } }), "csess-aaaaaa", "plain", h.h);
    expect(h.streamed[0]!.detail.text).toBe("via new mode=none "); expect(store.get("csess-aaaaaa")).toBe("stub-1");
  });
  test("a program that cannot start fails the turn plainly and never hangs or crashes", async () => {
    const agent = mk("p1", { launch: () => ({ cmd: "/nonexistent/acp-adapter", args: [] }), store: { get: () => null, set: () => undefined } });
    await expect(run(agent, "csess-aaaaaa", "plain", host().h)).rejects.toMatchObject({ reason: "agent_exit" });
  });
  test("the adapter sees no hub secrets", () => {
    const env = adapterEnv({ PATH: "/bin", HOME: "/h", MAIPAI_SESSION_KEY_SECRET: "x", STACK_TOKEN: "y", OPENAI_API_KEY: "z" });
    expect(env).toEqual({ PATH: "/bin" }); // HOME and the config homes come only from the person's own folder (codingOutsideIsolation.test.ts)
  });
  test("an ask reaches host.permit with the command; yes picks allow_once and the tool ends ok, no picks reject_once and it ends in error", async () => {
    for (const [answer, status, pick] of [["allow", "ok", "a1"], ["deny", "error", "r1"]] as const) {
      const h = host(answer); await run(mk("p1", { store: { get: () => null, set: () => undefined } }), "csess-aaaaaa", "ask", h.h);
      expect(h.asked).toEqual([{ effect: "command", detail: { command: "ls -la" } }]);
      const ask = h.streamed.find((e) => e.kind === "approval_ask")!; expect(ask.detail.what).toBe("ls -la");
      const end = h.streamed.find((e) => e.kind === "tool_end")!; expect(end.detail.status).toBe(status); expect(String(end.detail.output)).toBe(`picked ${pick}`);
    }
  });
  test("Stop sends session/cancel and the turn returns", async () => {
    const ctl = new AbortController(); const h = host();
    const p = run(mk("p1", { store: { get: () => null, set: () => undefined } }), "csess-aaaaaa", "hang", h.h, ctl.signal);
    setTimeout(() => ctl.abort(), 400);
    expect(await p).toEqual({});
  });
  test("a Stop the adapter ignores: after the grace the program is closed and the turn ends stopped (fake clock)", async () => {
    let now = 0; const timers: { at: number; fn: () => void }[] = [];
    __setWatchClockForTests({ now: () => now, setTimer: (fn, ms) => { const t = { at: now + ms, fn }; timers.push(t); return t; }, clearTimer: (h) => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1); } });
    try {
      const ctl = new AbortController(); const h = host(); let settled = false;
      const p = run(mk("p1", { store: { get: () => null, set: () => undefined } }), "csess-aaaaaa", "deaf", h.h, ctl.signal).then((r) => { settled = true; return r; });
      await new Promise((r) => setTimeout(r, 600)); // the adapter is up and the prompt is out
      ctl.abort(); await new Promise((r) => setTimeout(r, 300));
      expect(settled).toBe(false); // cancelled, no reply, still inside the grace
      now += 21_000; for (const t of timers.filter((x) => x.at <= now)) { timers.splice(timers.indexOf(t), 1); t.fn(); } // the grace passes; later timers (the quiet watch) stay
      expect(await p).toEqual({}); expect(settled).toBe(true);
    } finally { __resetWatchdogForTests(); }
  });
  test("a missing login is a plain refusal, not the adapter's text", async () => {
    await expect(run(mk("p1", { store: { get: () => null, set: () => undefined } }), "csess-aaaaaa", "auth", host().h)).rejects.toMatchObject({ reason: "outside_login" });
  });
  test("a child or teen never reaches an outside agent: ready says so and a run is refused before any program starts", async () => {
    const agent = mk("p1", { mayUseOutside: () => false, launch: () => { throw new Error("must not launch"); } });
    expect(agent.ready?.("csess-aaaaaa")).toMatch(/Only adults/);
    await expect(run(agent, "csess-aaaaaa", "plain", host().h)).rejects.toMatchObject({ reason: "no_access" });
  });
  test("not installed is a plain line that says what to do", () => {
    const agent = createAcpAgent({ worker: "claude-code", workspaceOf: () => "/tmp", personOf: () => "p1", mayUseOutside: () => true });
    expect(agent.ready?.("csess-aaaaaa")).toMatch(/coding component is not installed.*with the Stack/);
  });
});

describe("the Claude API worker needs the person's own key", () => {
  test("creating a claude-api session without one says so in plain words", () => {
    resetDb(); setOutsideCredentialCheck(accountsCredentialCheck); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true);
    expect(() => createCodingSession(person(), { title: "T", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, environment_id: "cenv-abcdef12", worker: "claude-api" })).toThrow(/Set up the Claude API in Settings/);
    setOutsideCredentialCheck(null);
  });
});

describe("through the registry and a real session", () => {
  let restore: () => void = () => undefined;
  beforeEach(() => { resetDb(); restore = isolateQueueProvidersForTests(); __resetCodingTurnsForTests(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); __setMissingCodingPieceForTests(null); registerQueueProvider(codingQueueProvider); setOutsideCredentialCheck(() => true); });
  afterEach(() => { setOutsideCredentialCheck(null); restore(); __resetCodingTurnsForTests(); });
  test("a codex session runs on the stub, its stream lands on the trail and the transcript, and the next turn resumes", async () => {
    const a = person();
    setCodingRuntime({ agent: { runTurn: async () => ({}) }, sandbox: fakeSandbox().sandbox });
    registerCodingAgent("codex", createAcpAgent({ worker: "codex", launch: stubLaunch, workspaceOf: () => mkdtempSync(join(tmpdir(), "acp-ws-")), personOf: () => a.id, mayUseOutside: () => true }));
    const s = createCodingSession(a, { title: "T", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, environment_id: "cenv-abcdef12", worker: "codex" });
    await turnFinished(submitTurn(a, s.id, "plain").turn_id);
    expect(listCodingEvents(a.id, s.id).map((e) => e.kind)).toEqual(expect.arrayContaining(["plan_update", "usage", "state"]));
    expect(JSON.stringify(listCodingMessages(a.id, s.id))).toContain("via new mode=none");
    await turnFinished(submitTurn(a, s.id, "plain").turn_id);
    expect(JSON.stringify(listCodingMessages(a.id, s.id))).toContain("via load mode=none");
  });
});
