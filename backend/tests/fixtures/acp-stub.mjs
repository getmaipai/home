// A stand-in ACP adapter for tests: ndjson JSON-RPC over stdio. The prompt text picks the scenario.
import { createInterface } from "node:readline";
let nextId = 1000; const waits = new Map(); let cancelResolve = null; let sid = "stub-1";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const upd = (u) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: u } });
const ask = (params) => new Promise((resolve) => { const id = nextId++; waits.set(id, resolve); out({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: sid, ...params } }); });
const rl = createInterface({ input: process.stdin });
let method = "new"; let airSeen = false; let bgStopped = null; let modeSet = "none"; let modelSet = "none"; let effortSet = "none"; let mcpSeen = 0;
rl.on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined && !m.method) { waits.get(m.id)?.(m.result); waits.delete(m.id); return; }
  if (m.method === "session/cancel") { cancelResolve?.(); return; }
  const reply = (result) => out({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "_session/async_task/stop") { const ok = m.params.asyncTaskId === "bg-1" && bgStopped !== null; reply({ stopped: ok }); if (ok) { upd({ sessionUpdate: "async_task_state_update", asyncTaskId: "bg-1", state: "stopped" }); bgStopped(); } return; }
  if (m.method === "initialize") airSeen = (m.params.clientCapabilities?._meta?.jetbrains?.air?.capabilities ?? []).includes("asyncTasks");
  if (m.method === "initialize") return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [], ...(process.argv.find((a) => a.startsWith("--version=")) ? { agentInfo: { name: "stub", version: process.argv.find((a) => a.startsWith("--version=")).slice(10) } } : {}) });
  if (m.method === "session/set_model") { modelSet = m.params.modelId; return reply({}); }
  if (m.method === "session/set_config_option") { effortSet = `${m.params.configId}=${m.params.value}`; return reply({}); }
  if (m.method === "session/set_mode") { modeSet = m.params.modeId; return reply({}); }
  if (m.method === "session/new") { method = "new"; mcpSeen = (m.params.mcpServers ?? []).length; return reply({ sessionId: sid, models: { availableModels: [{ modelId: "m-fast", name: "Fast" }, { modelId: "m-big", name: "Big" }] }, configOptions: [{ id: "reasoning_effort", name: "Effort", options: [{ value: "low" }, { value: "high" }] }] }); }
  if (m.method === "session/load") { mcpSeen = (m.params.mcpServers ?? []).length; if (m.params.sessionId === "gone") return out({ jsonrpc: "2.0", id: m.id, error: { code: -32002, message: "no such session" } }); method = "load"; sid = m.params.sessionId; upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OLD ANSWER" } }); upd({ sessionUpdate: "tool_call", toolCallId: "old", title: "old", kind: "execute", status: "completed" }); upd({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "old" } }); return reply({}); }
  if (m.method === "session/prompt") {
    const text = m.params.prompt[0].text;
    if (text.includes("quota")) return out({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "You have hit your usage limit (429)" } });
    if (text.includes("oldversion")) return out({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "unsupported protocol version" } });
    if (text.includes("netdown")) return out({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "fetch failed: getaddrinfo ENOTFOUND api.example.com" } });
    if (text.includes("auth")) return out({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } });
    if (text.includes("deaf")) { await new Promise(() => undefined); } // never answers and ignores session/cancel
    if (text.includes("hang")) { await new Promise((r) => { cancelResolve = r; }); return reply({ stopReason: "cancelled" }); }
    upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `via ${method} mode=${modeSet} ` } });
    if (text.includes("envreport")) upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(Object.fromEntries(["HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"].map((k) => [k, process.env[k] ?? null])) ) } });
    if (text.includes("report")) upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `model=${modelSet} effort=${effortSet} mcp=${mcpSeen} ` } });
    if (text.includes("helper")) {
      upd({ sessionUpdate: "tool_call", toolCallId: "h1", title: "Explore", kind: "think", status: "pending", rawInput: { description: "look around" }, _meta: { claudeCode: { toolName: "Agent" } } });
      upd({ sessionUpdate: "tool_call", toolCallId: "c1", title: "Read a.ts", kind: "read", status: "pending", _meta: { claudeCode: { toolName: "Read", parentToolUseId: "h1" } } });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed" });
      upd({ sessionUpdate: "tool_call", toolCallId: "hb", title: "SubagentHandback", kind: "other", status: "pending", _meta: { claudeCode: { toolName: "SubagentHandback" } } });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "hb", status: "completed" });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "h1", status: "completed", content: [{ type: "content", content: { type: "text", text: "found two files" } }] });
    }
    if (text.includes("diff")) { upd({ sessionUpdate: "tool_call", toolCallId: "d1", title: "Edit a.ts", kind: "edit", status: "pending", rawInput: { path: "a.ts" } }); upd({ sessionUpdate: "tool_call_update", toolCallId: "d1", status: "completed", content: [{ type: "diff", path: "a.ts", oldText: "one\ntwo\n", newText: "one\nthree\nfour\n" }] }); }
    if (text.includes("claudewrite")) { // real Claude order: the diff rides an earlier update with no status; the completed update has null content
      upd({ sessionUpdate: "tool_call", toolCallId: "w1", title: "Preparing file…", kind: "edit", status: "pending", content: [] });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "w1", title: "Write /ws/out.txt" });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "w1", content: [{ type: "diff", path: "/ws/out.txt", oldText: null, newText: "done" }] });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "w1", status: "completed", content: null });
    }
    if (text.includes("airreport")) upd({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `air=${airSeen} ` } });
    if (text.includes("bgtask")) { // Claude Code's background commands: one it can stop, one monitor it cannot, one that ends by itself
      upd({ sessionUpdate: "async_task_spawned", asyncTaskId: "bg-1", name: "bun run dev", taskType: "local_bash", description: "Dev server", canStop: true });
      upd({ sessionUpdate: "async_task_spawned", asyncTaskId: "bg-2", name: "watch log", taskType: "monitor", description: "Watching the log", canStop: false });
      upd({ sessionUpdate: "async_task_spawned", asyncTaskId: "bg-3", name: "sleep 1", taskType: "local_bash", canStop: true });
      upd({ sessionUpdate: "async_task_state_update", asyncTaskId: "bg-3", state: "completed" });
      await new Promise((r) => { bgStopped = r; cancelResolve = r; });
      bgStopped = null;
    }
    if (text.includes("asyncagent")) { // an async helper: the launch note completes the call at once, its own calls come later
      upd({ sessionUpdate: "tool_call", toolCallId: "a1", title: "Task", kind: "think", status: "pending", _meta: { claudeCode: { toolName: "Agent" } } });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "a1", _meta: { claudeCode: { toolResponse: { isAsync: true, status: "async_launched" } } } });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "a1", status: "completed", content: [{ type: "content", content: { type: "text", text: "Async agent launched successfully." } }] });
      upd({ sessionUpdate: "tool_call", toolCallId: "a2", title: "Read hello.txt", kind: "read", status: "pending", _meta: { claudeCode: { toolName: "Read", parentToolUseId: "a1" } } });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "a2", status: "completed" });
    }
    if (text.includes("mcpping")) { // Codex: the title and input ride the earlier tool_call; the ask carries only the id and kind
      upd({ sessionUpdate: "tool_call", toolCallId: "m1", title: "home: home_ping", kind: "execute", status: "in_progress" });
      const r = await ask({ toolCall: { toolCallId: "m1", kind: "execute", status: "pending" }, options: [{ optionId: "a1", kind: "allow_once", name: "Allow" }, { optionId: "r1", kind: "reject_once", name: "Reject" }] });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "m1", status: r?.outcome?.optionId === "a1" ? "completed" : "failed" });
    }
    if (text.includes("expiredmid")) { upd({ sessionUpdate: "tool_call", toolCallId: "e1", title: "npm test", kind: "execute", status: "in_progress", rawInput: { command: "npm test" } }); return out({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } }); }
    if (text.includes("slowtool")) { // a test run: the call starts, nothing arrives for a while, then it ends
      upd({ sessionUpdate: "tool_call", toolCallId: "s1", title: "npm test", kind: "execute", status: "in_progress", rawInput: { command: "npm test" } });
      await new Promise((r) => setTimeout(r, 700));
      upd({ sessionUpdate: "tool_call_update", toolCallId: "s1", status: "completed" });
    }
    if (text.includes("meter")) upd({ sessionUpdate: "usage_update", used: 4200, size: 100000 });
    if (text.includes("limits")) upd({ sessionUpdate: "usage_update", used: 5, size: 100, cost: { amount: 0.145, currency: "USD" }, _meta: { "_claude/rateLimit": { status: "allowed", resetsAt: 1798304400, rateLimitType: "seven_day", unifiedWindows: { seven_day: { utilization: 0.23, resetsAt: 1798304400, status: "allowed" } } } } });
    if (text.includes("askpath ")) { // an ask that names a path: "askpath <path>"
      const target = text.split("askpath ")[1].trim(); const command = `cat ${target}`;
      upd({ sessionUpdate: "tool_call", toolCallId: "tp1", title: "Run cat", kind: "execute", status: "pending", rawInput: { command } });
      const r = await ask({ toolCall: { toolCallId: "tp1", title: "Run cat", kind: "execute", rawInput: { command } }, options: [{ optionId: "a1", kind: "allow_once", name: "Allow" }, { optionId: "r1", kind: "reject_once", name: "Reject" }] });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "tp1", status: r?.outcome?.optionId === "a1" ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: `picked ${r?.outcome?.optionId}` } }] });
      return reply({ stopReason: "end_turn" });
    }
    if (text.includes("ask")) {
      upd({ sessionUpdate: "tool_call", toolCallId: "tc1", title: "Run ls", kind: "execute", status: "pending", rawInput: { command: "ls -la" } });
      const r = await ask({ toolCall: { toolCallId: "tc1", title: "Run ls", kind: "execute", rawInput: { command: "ls -la" } }, options: [{ optionId: "a1", kind: "allow_once", name: "Allow" }, { optionId: "a2", kind: "allow_always", name: "Always" }, { optionId: "r1", kind: "reject_once", name: "Reject" }] });
      upd({ sessionUpdate: "tool_call_update", toolCallId: "tc1", status: r?.outcome?.optionId === "a1" ? "completed" : "failed", content: [{ type: "content", content: { type: "text", text: `picked ${r?.outcome?.optionId}` } }] });
    }
    upd({ sessionUpdate: "plan", entries: [{ content: "step one", status: "in_progress", priority: "medium" }] });
    if (!text.includes("meter")) upd({ sessionUpdate: "usage_update", used: 10, size: 100 });
    return reply({ stopReason: "end_turn", usage: text.includes("nousage") ? undefined : { totalTokens: 30, inputTokens: 20, outputTokens: 10, cachedReadTokens: 5 } });
  }
  out({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "nope" } });
});
