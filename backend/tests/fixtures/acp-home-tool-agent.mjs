// A stand-in ACP adapter for the Home tool tests: ndjson JSON-RPC over stdio. It reaches Home's tool the way a real program does, through the stdio tool
// server named in session/new, except that it opens the socket itself instead of starting the bridge program. Words in the prompt pick what it does:
// "call" (once per word) calls start_local_helper; "askfirst" asks Home for permission before each call, as Claude Code does; "second" tries a second
// connection; "long" sends an oversized brief; "othertool" calls a tool Home does not offer; "notify" sends the call as a notification; "hang" never ends.
import { createInterface } from "node:readline";
import { connect } from "node:net";
let nextId = 1000; const waits = new Map(); const sid = "ht-1"; let servers = [];
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const say = (text) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
const ask = (params) => new Promise((resolve) => { const id = nextId++; waits.set(id, resolve); out({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: sid, ...params } }); });
function tool(path) {
  const sock = connect(path); let buf = ""; const pending = new Map(); let n = 1; let dead = false;
  sock.on("error", () => { dead = true; for (const r of pending.values()) r(null); });
  sock.on("close", () => { dead = true; for (const r of pending.values()) r(null); });
  sock.on("data", (d) => { buf += String(d); let at; while ((at = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, at)); buf = buf.slice(at + 1); pending.get(m.id)?.(m); pending.delete(m.id); } });
  return {
    request: (method, params, ms = 4000) => new Promise((resolve) => { if (dead) return resolve(null); const id = n++; pending.set(id, resolve); sock.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); setTimeout(() => { if (pending.delete(id)) resolve(null); }, ms); }),
    notify: (method, params) => sock.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"),
    end: () => sock.destroy(),
  };
}
createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined && !m.method) { waits.get(m.id)?.(m.result); waits.delete(m.id); return; }
  if (m.method === "session/cancel") process.exit(0); // a stop ends the program at once, as a kill would
  const reply = (result) => out({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return reply({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
  if (m.method === "session/new") { servers = m.params.mcpServers ?? []; return reply({ sessionId: sid }); }
  if (m.method !== "session/prompt") return reply({});
  const text = m.params.prompt[0].text; const words = text.split(/\s+/);
  const home = servers.find((s) => s.name === "home");
  const report = { server: home ? { command: home.command, flag: home.args[0], extra: home.args.length, keys: Object.keys(home).sort() } : null, tools: [], calls: [], asks: [] };
  if (!home) { say(JSON.stringify(report)); return reply({ stopReason: "end_turn" }); }
  const t = tool(home.args[1]);
  report.init = (await t.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "stand-in", version: "1" } }))?.result?.serverInfo?.name ?? null;
  report.tools = ((await t.request("tools/list", {}))?.result?.tools ?? []).map((x) => x.name);
  if (words.includes("second")) { const two = tool(home.args[1]); report.second = (await two.request("tools/list", {}, 600)) === null ? "dropped" : "answered"; two.end(); }
  if (words.includes("notify")) { t.notify("tools/call", { name: "start_local_helper", arguments: { brief: "Sent as a notification" } }); await new Promise((r) => setTimeout(r, 150)); }
  if (words.includes("othertool")) { const r = await t.request("tools/call", { name: "home_delete_everything", arguments: {} }); report.calls.push({ isError: r?.result?.isError ?? null, text: r?.result?.content?.[0]?.text ?? null }); }
  let i = 0;
  for (const w of words) {
    if (w !== "call") continue;
    i += 1; const brief = words.includes("long") ? "x".repeat(9000) : `Find the TODO lines, part ${i}\nSecond line that the card does not show`;
    if (words.includes("askfirst")) {
      const a = await ask({ toolCall: { toolCallId: `tc-${i}`, title: "home: start_local_helper", kind: "other", rawInput: { brief } }, options: [{ optionId: "yes", kind: "allow_once", name: "Yes" }, { optionId: "always", kind: "allow_always", name: "Always" }, { optionId: "no", kind: "reject_once", name: "No" }] });
      const picked = a?.outcome?.optionId ?? a?.outcome?.outcome ?? null; report.asks.push(picked);
      if (picked !== "yes") continue;
    }
    const r = await t.request("tools/call", { name: "start_local_helper", arguments: { brief } }, 20000);
    report.calls.push({ isError: r?.result?.isError ?? null, text: r?.result?.content?.[0]?.text ?? null });
  }
  if (words.includes("hang")) { say("HANGING"); return; }
  t.end(); say(JSON.stringify(report)); reply({ stopReason: "end_turn" });
});
