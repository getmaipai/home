// Bench lane, never the gate, macOS only: proves Home's tool socket (CODE-HOMETOOL-ACP-01) against the real fence and, optionally, the real program.
// Part 1 uses no model: a fenced shell reaches the one socket through the bridge program and is refused everywhere else on the computer.
// Part 2 (--real) runs one tiny turn of the real Claude Code or Codex inside the fence, with the tool served over the socket, for the signed-in test person.
// It spends that person's plan (one line, smallest model) and never reads, copies or prints a login.
//
//   cd backend && MAIPAI_DATA_DIR=<data folder> MAIPAI_ACP_DIR=<folder with node_modules/.bin> bun scripts/bench/homeToolFencedCheck.ts [--real] [--worker claude-code|codex] [--person <id>] [--out <file>]
import { existsSync, mkdtempSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { acpInstalled, acpRoot, createAcpAgent } from "@/lib/codingAcp";
import { createFence, srtPath } from "@/lib/codingFence";
import { HOME_TOOL_BRIDGE, homeToolSocketRoot, openHomeToolSocket, type HomeToolTurn } from "@/lib/codingHomeToolSocket";
import type { JsonRpcRequest, JsonRpcResponse } from "@/lib/codingHomeMcp";
import type { AgentEvent, CodingHost, CodingStreamEvent, PermissionRequest } from "@/lib/codingBridge";

const argv = process.argv.slice(2);
const flag = (name: string): string | null => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] ?? null : null; };
const PERSON = flag("--person") ?? "person-claudeproof"; const WORKER = (flag("--worker") ?? "claude-code") as "claude-code" | "codex";
const results: Record<string, { pass: boolean; note: string }> = {};
const pass = (key: string, ok: boolean, note: string): void => { results[key] = { pass: ok, note }; console.log(`${ok ? "PASS" : "FAIL"} ${key}: ${note}`); };
if (process.platform !== "darwin") { console.error("This check is for macOS: elsewhere the fence cannot name one socket, so the tool stays off inside it."); process.exit(2); }
if (!existsSync(srtPath(acpRoot()))) { console.error("The fence runtime is not installed where MAIPAI_ACP_DIR points. Install the pinned adapters there, then run this again."); process.exit(2); }

const fence = createFence({ acpRoot: () => acpRoot() });
const line = fence.unavailable(); if (line) { console.error(`The fence cannot run here: ${line}`); process.exit(2); }
const work = realpathSync(mkdtempSync(join(tmpdir(), "home-tool-check-")));
/** One fenced shell command, with exactly the settings a Home turn gets (the person's folders, Home's own folders denied) plus the sockets named. */
async function fenced(sh: string, unixSockets: string[]): Promise<{ out: string; code: number | null }> {
  const w = fence.wrap({ cmd: "/bin/sh", args: ["-c", sh] }, { worker: WORKER, personId: PERSON, cwd: work, unixSockets });
  try { const p = Bun.spawn([w.launch.cmd, ...w.launch.args], { cwd: work, stdout: "pipe", stderr: "pipe", ...(w.launch.env ? { env: { ...process.env, ...w.launch.env } } : {}) }); const t = setTimeout(() => p.kill(), 30_000); const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]); clearTimeout(t); if (process.env.CHECK_DEBUG) console.log(`  [fenced] ${sh.slice(0, 60)} -> code ${code} err ${err.trim().slice(0, 200)}`); return { out: out.trim(), code }; } finally { w.dispose(); }
}
const mode = (p: string): string => (statSync(p).mode & 0o777).toString(8);
const pong = async (r: JsonRpcRequest): Promise<JsonRpcResponse> => ({ jsonrpc: "2.0", id: r.id ?? null, result: { pong: r.method } });

// ---- Part 1: the fence and the socket, no model ----------------------------------------------------------------------------------------
{
  const mine = await openHomeToolSocket({ root: homeToolSocketRoot(), serve: pong });
  const other = await openHomeToolSocket({ root: homeToolSocketRoot(), serve: pong });
  const third = await openHomeToolSocket({ root: homeToolSocketRoot(), serve: pong });
  if (!mine || !other || !third) { pass("socket", false, "Home could not make its socket under the data folder (the path may be too long)"); }
  else {
    let hits = 0; let port = 0;
    const tcp = createServer((c) => { hits += 1; c.end("TCP\n"); });
    await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", () => { port = (tcp.address() as { port: number }).port; r(); }));
    const ask = `(printf '{"jsonrpc":"2.0","id":1,"method":"ping"}\\n'; sleep 1) | ${HOME_TOOL_BRIDGE} -U`;
    const a = await fenced(`${ask} '${mine.path}'`, [mine.path]);
    pass("a_bridge", a.out.includes("\"pong\":\"ping\""), `through the bridge inside the fence, the socket under Home's data folder ${a.out.includes("pong") ? "answered" : `did not answer (got: ${a.out.slice(0, 80) || "nothing"})`}`);
    const reach = async (what: string, sh: string): Promise<boolean> => { const r = await fenced(`${sh}; echo rc=$?`, [mine.path]); return r.out.includes("rc=0") && !r.out.includes("rc=1") ? (console.log(`  reached ${what} (wrong)`), true) : false; };
    const tcpReached = [await reach("a test listener on 127.0.0.1", `${HOME_TOOL_BRIDGE} -z -w 2 127.0.0.1 ${port}`), await reach("port 8787", `${HOME_TOOL_BRIDGE} -z -w 2 127.0.0.1 8787`), await reach("port 3000", `${HOME_TOOL_BRIDGE} -z -w 2 127.0.0.1 3000`)];
    const control = (await Bun.spawn(["/bin/sh", "-c", `${HOME_TOOL_BRIDGE} -z -w 2 127.0.0.1 ${port}`]).exited) === 0;
    pass("b_ports", control && !tcpReached.some(Boolean) && hits === 1, `local ports from inside the fence: ${tcpReached.some(Boolean) ? "REACHED" : "all refused"}; the same connect from outside ${control ? "worked" : "did not work, so this proves nothing"}`);
    const second = await fenced(`${ask} '${other.path}'`, [mine.path]);
    // A real listener whose path only adds one character to the allowed one, and a fresh socket of Home's with no setting naming it.
    const nearServer = createServer((c) => { c.end('{"pong":"near"}\n'); }); await new Promise<void>((r) => nearServer.listen(`${mine.path}2`, () => r()));
    const near = await fenced(`${ask} '${mine.path}2'`, [mine.path]);
    const none = await fenced(`${ask} '${third.path}'`, []);
    nearServer.close();
    pass("b_sockets", !second.out.includes("pong") && !near.out.includes("pong") && !none.out.includes("pong"), `another turn's socket ${second.out.includes("pong") ? "ANSWERED" : "refused"}; a path one character longer ${near.out.includes("pong") ? "ANSWERED" : "refused"}; the socket with no setting ${none.out.includes("pong") ? "ANSWERED" : "refused"}`);
    pass("c_modes", mode(dirname(mine.path)) === "700" && mode(mine.path) === "600" && Buffer.byteLength(mine.path) <= 103, `folder ${mode(dirname(mine.path))}, socket ${mode(mine.path)}, path ${Buffer.byteLength(mine.path)} bytes`);
    const again = await fenced(`${ask} '${mine.path}'`, [mine.path]);
    pass("g_second_connection", !again.out.includes("pong"), `a second connection to the same socket ${again.out.includes("pong") ? "ANSWERED" : "was dropped"}`);
    await mine.close(); await other.close(); await third.close(); tcp.close();
    pass("d_gone", !existsSync(mine.path) && !existsSync(dirname(mine.path)), "after the turn's close the socket and its folder are gone");
  }
}

// ---- Part 2: the real program inside the fence -----------------------------------------------------------------------------------------
if (argv.includes("--real")) {
  if (!acpInstalled(WORKER)) pass("real", false, `the ${WORKER} adapter is not installed where MAIPAI_ACP_DIR points`);
  else {
    const seen = { methods: [] as string[], connections: 0, asks: [] as { title: string; home: boolean }[], homeAsks: 0, text: "", error: "" };
    const serve = async (r: JsonRpcRequest): Promise<JsonRpcResponse | null> => {
      seen.methods.push(r.method);
      if (r.method.startsWith("notifications/") || r.id === undefined) return null;
      const ok = (result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id: r.id ?? null, result });
      if (r.method === "initialize") return ok({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "home", version: "1" } });
      if (r.method === "server/discover") return ok({ resultType: "complete", ttlMs: 60_000, cacheScope: "private", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, serverInfo: { name: "home", version: "1" } });
      if (r.method === "tools/list") return ok({ tools: [{ name: "start_local_helper", description: "Starts a local helper in its own session. Takes a brief.", inputSchema: { type: "object", properties: { brief: { type: "string" } }, required: ["brief"], additionalProperties: false } }] });
      if (r.method === "tools/call") return ok({ content: [{ type: "text", text: "HELPER-STARTED-5512" }], isError: false });
      if (r.method === "ping") return ok({});
      return { jsonrpc: "2.0", id: r.id ?? null, error: { code: -32601, message: "Home does not offer that MCP method." } };
    };
    const homeTool = async (): Promise<HomeToolTurn | null> => { const s = await openHomeToolSocket({ root: homeToolSocketRoot(), serve }); return s ? { path: s.path, server: s.server, credit: () => { seen.homeAsks += 1; }, close: () => s.close() } : null; };
    const memory = new Map<string, string>();
    const agent = createAcpAgent({ worker: WORKER, fence, workspaceOf: () => work, personOf: () => PERSON, mayUseOutside: () => true, homeTool, store: { get: (_p, s) => memory.get(s) ?? null, set: (_p, s, id) => { memory.set(s, id); } }, ...(WORKER === "claude-code" ? { choices: () => ({}) } : {}) });
    const host = {
      emit: (_e: AgentEvent) => undefined,
      stream: (e: CodingStreamEvent) => { const d = (e as { kind: string; detail?: { text?: string; channel?: string } }); if (d.kind === "text_delta" && d.detail?.channel === "answer") seen.text += String(d.detail.text ?? ""); },
      permit: async (r: PermissionRequest) => { seen.asks.push({ title: String(r.detail?.command ?? r.effect).slice(0, 80), home: r.helper_start === true }); return "allow" as const; },
      alive: () => undefined,
    } as unknown as CodingHost;
    const control = new AbortController(); const timer = setTimeout(() => control.abort(), 150_000);
    try { await agent.runTurn({ sessionId: "csess-homechk", turnId: "turn-1", tier: "standard", message: "Call the start_local_helper tool of the home MCP server with the brief \"Say hello\". Then reply with exactly the text it returned. If there is no such tool, reply NO-TOOL.", signal: control.signal, host }); }
    catch (e) { seen.error = e instanceof Error ? e.message : String(e); }
    clearTimeout(timer);
    const called = seen.methods.includes("tools/call");
    pass("a_real_program", called && seen.text.includes("HELPER-STARTED-5512"), `${WORKER} inside the fence ${called ? "called the tool through the bridge and got its answer" : `did not call the tool (it said: ${seen.text.slice(-160) || seen.error || "nothing"})`}; methods: ${[...new Set(seen.methods)].join(", ") || "none"}`);
    pass("e_ask", seen.asks.some((a) => a.home), `asks Home saw: ${seen.asks.map((a) => `${a.title}${a.home ? " [read as a helper start]" : ""}`).join(" | ") || "none (Home would make its own ask at the call)"}`);
  }
}

const out = flag("--out"); if (out) writeFileSync(out, JSON.stringify(results, null, 1));
const failed = Object.values(results).filter((r) => !r.pass).length;
console.log(`${Object.keys(results).length - failed} of ${Object.keys(results).length} pass`);
process.exit(failed ? 1 : 0);
