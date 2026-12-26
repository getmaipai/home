#!/usr/bin/env node
// Bench lane, never the gate: drives the REAL pinned codex-acp adapter (and through it the Codex login on this computer) with one-line prompts in a
// scratch folder, records every JSON-RPC line both ways as a fixture, and writes a per-row verdict. It spends a little of the signed-in person's
// Codex quota (it prints the 5 hour and weekly percentages before and after). It never reads, copies or stores a login: it only starts the adapter.
//
//   node scripts/bench/codexRealCheck.mjs [scenario ...]      scenarios: probe start permission stop resume failures isolation steer attach fenced srt (default: all)
//   MAIPAI_ACP_DIR=<folder with node_modules/.bin/codex-acp>  where the pinned adapter is installed
//
// Fixtures land in backend/tests/fixtures/codex-acp/<scenario>.ndjson (paths scrubbed); the verdict in data-scratch/codex-worker/real-check.json.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const acpDir = process.env.MAIPAI_ACP_DIR?.trim();
if (!acpDir) { console.error("Set MAIPAI_ACP_DIR to the folder where the pinned codex-acp adapter is installed, then run this again."); process.exit(2); }
const bin = join(acpDir, "node_modules", ".bin", "codex-acp");
const fixtureDir = join(repo, "backend", "tests", "fixtures", "codex-acp");
const verdictFile = join(repo, "data-scratch", "codex-worker", "real-check.json");
mkdirSync(fixtureDir, { recursive: true }); mkdirSync(dirname(verdictFile), { recursive: true });
const mcpEcho = join(fixtureDir, "home-tool-echo.mjs");
const ENV_KEEP = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "TERM", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "CODEX_HOME", "SSL_CERT_FILE", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];
const baseEnv = () => Object.fromEntries(ENV_KEEP.filter((k) => typeof process.env[k] === "string").map((k) => [k, process.env[k]]));

class Client {
  constructor(cwd, { env = {}, cmd = bin, args = [], exactEnv = false } = {}) {
    this.cwd = cwd; this.log = []; this.updates = []; this.asks = []; this.pending = new Map(); this.id = 0; this.buf = ""; this.stderr = "";
    this.answer = () => null;
    this.child = spawn(cmd, args, { cwd, env: exactEnv ? env : { ...baseEnv(), ...env }, stdio: ["pipe", "pipe", "pipe"] });
    this.pid = this.child.pid;
    this.exited = new Promise((resolve) => { this.child.on("exit", (code) => resolve(code)); this.child.on("error", (e) => { this.spawnError = e.code ?? String(e); for (const p of this.pending.values()) p.rej(new Error("spawn_failed")); resolve(null); }); });
    this.child.stdin.on("error", () => undefined);
    this.child.stderr.on("data", (d) => { this.stderr = (this.stderr + d).slice(-4000); });
    this.child.stdout.on("data", (d) => { this.buf += d; let i; while ((i = this.buf.indexOf("\n")) >= 0) { const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1); if (line) { try { this.on(JSON.parse(line)); } catch { /* not json */ } } } });
  }
  send(o) { this.log.push({ dir: "out", msg: o }); try { this.child.stdin.write(JSON.stringify(o) + "\n"); } catch { /* dead */ } }
  req(method, params, ms = 180_000) {
    const id = ++this.id;
    return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error(`timeout ${method}`)), ms); this.pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } }); this.send({ jsonrpc: "2.0", id, method, params }); });
  }
  notify(method, params) { this.send({ jsonrpc: "2.0", method, params }); }
  on(m) {
    this.log.push({ dir: "in", msg: m });
    if (m.id !== undefined && !m.method) { const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); m.error ? p.rej(Object.assign(new Error(m.error.message), { rpc: m.error })) : p.res(m.result); } return; }
    if (m.method === "session/update") { this.updates.push(m.params.update); return; }
    if (m.method === "session/request_permission") { this.asks.push(m.params); const optionId = this.answer(m.params.options ?? []); this.send({ jsonrpc: "2.0", id: m.id, result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } } }); return; }
    if (m.id !== undefined) this.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } });
  }
  init() { return this.req("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "maipai-home", version: "1" } }, 60_000); }
  prompt(sessionId, text, ms) { const from = this.updates.length; return this.req("session/prompt", { sessionId, prompt: [{ type: "text", text }] }, ms).then((r) => ({ r, updates: this.updates.slice(from) })); }
  async stop() { try { this.child.stdin.end(); } catch { /* closed */ } const t = setTimeout(() => this.child.kill("SIGTERM"), 1500); await Promise.race([this.exited, new Promise((r) => setTimeout(r, 5000))]); clearTimeout(t); }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const text = (updates) => updates.filter((u) => u.sessionUpdate === "agent_message_chunk").map((u) => u.content?.text ?? "").join("");
const scratch = (name) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `codex-check-${name}-`))); writeFileSync(join(d, "hello.txt"), "hello\n"); return d; };
/** Fixture lines carry no home folder, no scratch folder name and no account detail. */
function save(name, clients, cwd) {
  const scrub = (s) => s.split(cwd).join("/workspace").split(homedir()).join("/home/person").split(repo).join("/repo").replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/g, "person@example.com").replace(/"label":"ChatGPT [^"]*"/g, '"label":"ChatGPT"').replace(/"plan":"[^"]*"/g, '"plan":"subscription"');
  const lines = clients.flatMap((c, i) => c.log.map((e) => scrub(JSON.stringify({ proc: i, ...e }))));
  writeFileSync(join(fixtureDir, `${name}.ndjson`), lines.join("\n") + "\n");
}
const meters = (quota) => Object.fromEntries((quota?.pools ?? []).filter((p) => p.poolId === "codex").flatMap((p) => p.meters ?? []).map((m) => [m.window, { used_percent: m.usedPercent, resets_at: m.resetsAt }]));
const setOpt = (c, sessionId, configId, value) => c.req("session/set_config_option", { sessionId, configId, value }, 30_000);
const mcp = () => [{ name: "home", command: process.execPath, args: [mcpEcho], env: [] }];

const verdict = existsSync(verdictFile) ? JSON.parse(readFileSync(verdictFile, "utf8")) : { rows: {} };
const row = (n, facts) => { verdict.rows[n] = { ...(verdict.rows[n] ?? {}), ...facts }; };
const scenarios = {
  /** No prompt, no quota: sign-in, limits, models and options as the adapter reports them. */
  async probe() {
    const cwd = scratch("probe"); const c = new Client(cwd);
    await c.init(); const quota = await c.req("quota/status", {}, 30_000); const made = await c.req("session/new", { cwd, mcpServers: [] });
    await c.stop(); save("probe", [c], cwd);
    const opts = Object.fromEntries((made.configOptions ?? []).map((o) => [o.id, o.options?.map((x) => x.value)]));
    return { quota: meters(quota), models: opts.model, efforts: opts.reasoning_effort, modes: opts.mode };
  },
  /** Rows 1, 2, 6, 7, 8: start with a model and effort, a turn with a file edit, usage, limits, a mid-session change, the context meter. */
  async start() {
    const cwd = scratch("start"); const c = new Client(cwd); await c.init();
    const before = meters(await c.req("quota/status", {}, 30_000));
    const made = await c.req("session/new", { cwd, mcpServers: [] }); const sid = made.sessionId;
    const model = (made.configOptions ?? []).find((o) => o.id === "model")?.options?.map((o) => o.value).filter((v) => /luna/.test(v)).shift() ?? made.configOptions?.find((o) => o.id === "model")?.currentValue;
    const a = await setOpt(c, sid, "model", model); await setOpt(c, sid, "reasoning_effort", "low"); await setOpt(c, sid, "mode", "workspace-write");
    const current = (res, id) => (res?.configOptions ?? []).find((o) => o.id === id)?.currentValue;
    const t1 = await c.prompt(sid, "Use apply_patch to create a file named out.txt containing the single word done. Then reply with the single word finished.");
    const changed = await setOpt(c, sid, "reasoning_effort", "medium");
    const t2 = await c.prompt(sid, "Reply with the single word ok. Use no tools.");
    const after = meters(await c.req("quota/status", {}, 30_000));
    await c.stop(); save("start", [c], cwd);
    const tools = t1.updates.filter((u) => u.sessionUpdate === "tool_call"); const ends = t1.updates.filter((u) => u.sessionUpdate === "tool_call_update" && u.status === "completed");
    const diffs = t1.updates.filter((u) => JSON.stringify(u.content ?? []).includes('"type":"diff"')).length;
    const meter = [...t1.updates, ...t2.updates].filter((u) => u.sessionUpdate === "usage_update").pop();
    const wrote = existsSync(join(cwd, "out.txt"));
    row("1", { adapter: !!sid && current(a, "model") === model });
    row("2", { adapter: text(t1.updates).length > 0 && tools.length > 0 && ends.length > 0 && wrote, diff_blocks: diffs, tool_kinds: [...new Set(tools.map((t) => t.kind))] });
    row("6", { adapter: !!t1.r.usage && Number.isFinite(before.PT5H?.used_percent) && !!before.P7D?.resets_at });
    row("7", { adapter: current(changed, "reasoning_effort") === "medium" && t2.r.stopReason === "end_turn" });
    row("8", { adapter: !!meter && Number.isFinite(meter.used) && meter.size > 0, context: meter ? { used: meter.used, size: meter.size } : null });
    return { model, usage: [t1.r.usage, t2.r.usage], before, after, diffs, wrote, meter };
  },
  /** Rows 3 and 9: a Home tool passed through over MCP asks first in read-only mode; deny, allow once, allow for the session. */
  async permission() {
    const cwd = scratch("perm"); const c = new Client(cwd); await c.init();
    const made = await c.req("session/new", { cwd, mcpServers: mcp() }); const sid = made.sessionId;
    await setOpt(c, sid, "reasoning_effort", "low"); await setOpt(c, sid, "mode", "read-only");
    const pick = (kind, nth = 0) => (options) => options.filter((o) => o.kind === kind)[nth]?.optionId ?? null;
    const ask = "Call the home_ping tool from the home MCP server once and reply with exactly what it returned.";
    c.answer = pick("reject_once"); const denied = await c.prompt(sid, ask); const asksAfterDeny = c.asks.length;
    c.answer = pick("allow_once"); const once = await c.prompt(sid, ask); const asksAfterOnce = c.asks.length;
    c.answer = pick("allow_always"); const always = await c.prompt(sid, ask); const asksAfterAlways = c.asks.length;
    c.answer = () => { throw new Error("asked again after allow for session"); }; let again; try { again = await c.prompt(sid, ask); } catch (e) { again = { r: { stopReason: `error:${e.message}` }, updates: [] }; }
    await c.stop(); save("permission", [c], cwd);
    const got = (t) => text(t.updates).includes("PONG-7731");
    const facts = { denied_ran: got(denied), once_ran: got(once), always_ran: got(always), again_ran: got(again), asks: [asksAfterDeny, asksAfterOnce - asksAfterDeny, asksAfterAlways - asksAfterOnce, c.asks.length - asksAfterAlways], options: (c.asks[0]?.options ?? []).map((o) => `${o.kind}:${o.name}`) };
    row("3", { adapter: asksAfterDeny > 0 && !facts.denied_ran && facts.once_ran && facts.always_ran && facts.again_ran && facts.asks[3] === 0, ...facts });
    row("9", { adapter: facts.once_ran, tool_title: c.updates.find((u) => u.sessionUpdate === "tool_call")?.title });
    return facts;
  },
  /** Row 4: cancel a running turn, then end; the adapter process and its children are gone. */
  async stop() {
    const cwd = scratch("stop"); const c = new Client(cwd); await c.init();
    const made = await c.req("session/new", { cwd, mcpServers: [] }); const sid = made.sessionId;
    await setOpt(c, sid, "reasoning_effort", "low"); await setOpt(c, sid, "mode", "workspace-write");
    const running = c.prompt(sid, "Run the shell command `sleep 60` and then reply done.", 90_000);
    await new Promise((r) => setTimeout(r, 8000));
    c.notify("session/cancel", { sessionId: sid }); const t = await running;
    const pid = c.pid; await c.stop(); await new Promise((r) => setTimeout(r, 1000)); save("stop", [c], cwd);
    const gone = !alive(pid);
    row("4", { adapter: t.r.stopReason === "cancelled" && gone, stop_reason: t.r.stopReason, process_gone: gone });
    return { stopReason: t.r.stopReason, gone };
  },
  /** Row 5: a second adapter process loads the first one's session (what a Home restart does) and the next turn remembers. */
  async resume() {
    const cwd = scratch("resume"); const a = new Client(cwd); await a.init();
    const made = await a.req("session/new", { cwd, mcpServers: [] }); const sid = made.sessionId;
    await setOpt(a, sid, "reasoning_effort", "low");
    await a.prompt(sid, "Remember the word marlow-7. Reply with the single word noted. Use no tools."); await a.stop();
    const b = new Client(cwd); const init = await b.init();
    await b.req("session/load", { sessionId: sid, cwd, mcpServers: [] }); const replayed = b.updates.length;
    const t = await b.prompt(sid, "Which word did I ask you to remember? Reply with only that word. Use no tools."); await b.stop(); save("resume", [a, b], cwd);
    const ok = !!init.agentCapabilities?.loadSession && replayed > 0 && text(t.updates).includes("marlow-7");
    row("5", { adapter: ok, replayed_updates: replayed });
    return { replayed, answer: text(t.updates).slice(0, 80) };
  },
  /** Row 10: what the adapter really says when there is no login, no network, or no program. No quota is spent. Quota exhausted cannot be made on demand: its fixture is hand-built from the real quota/status shape. */
  async failures() {
    const out = {};
    const attempt = async (name, opts) => {
      const cwd = scratch(name); const c = new Client(cwd, opts); const steps = {};
      const step = async (k, f) => { try { steps[k] = { ok: true, result: await f() }; } catch (e) { steps[k] = { ok: false, message: e.message, code: e.rpc?.code, data: e.rpc?.data }; } };
      let sid;
      await step("initialize", () => c.init().then((r) => ({ auth: r.authMethods?.map((m) => m.id) })));
      if (steps.initialize.ok) { await step("quota", () => c.req("quota/status", {}, 30_000).then((q) => ({ pools: q.pools?.length ?? 0 }))); await step("new", () => c.req("session/new", { cwd, mcpServers: [] }, 60_000).then((r) => { sid = r.sessionId; return {}; })); }
      if (sid) await step("prompt", () => c.prompt(sid, "Reply with the single word ok. Use no tools.", 90_000).then((t) => ({ stopReason: t.r.stopReason, text: text(t.updates).slice(0, 200) })));
      await c.stop(); save(`failure-${name}`, [c], cwd);
      out[name] = { steps, spawn_error: c.spawnError ?? null, stderr_tail: c.stderr.slice(-300) };
    };
    await attempt("signed-out", { env: { CODEX_HOME: mkdtempSync(join(tmpdir(), "codex-empty-home-")) } });
    await attempt("network-down", { env: { HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", ALL_PROXY: "http://127.0.0.1:9" } });
    await attempt("missing", { cmd: join(acpDir, "node_modules", ".bin", "codex-acp-not-here") });
    const failed = (o) => Object.values(o.steps).some((s) => !s.ok) || !!o.spawn_error || /error|fail|unauth|sign|log ?in/i.test(JSON.stringify(o.steps.prompt ?? ""));
    row("10", { adapter: failed(out["signed-out"]) && failed(out["network-down"]) && failed(out.missing), quota_exhausted: "hand-built fixture, not observed" });
    return out;
  },
  /** Rows 11, 12, 13: under an exact scrubbed environment and a throwaway per-person config home, the adapter sees no login of the computer's own user (no prompt, no quota).
   *  Two homes at once stand for two people: each process has its own home and neither is signed in. A signed-in per-person home needs that person's own sign-in and is not made here. */
  async isolation() {
    const scrub = ["PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TERM"];
    const person = async (name, extra) => {
      const cwd = scratch(name); const env = Object.fromEntries(scrub.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
      const c = new Client(cwd, { env: { ...env, ...extra }, exactEnv: true }); const out = { pid: c.pid };
      const code = async (f) => { try { await f(); return "ok"; } catch (e) { return e.rpc?.code ?? e.message; } };
      await c.init(); out.quota = await code(() => c.req("quota/status", {}, 30_000)); out.session = await code(() => c.req("session/new", { cwd, mcpServers: [] }, 60_000));
      out.auth = c.log.filter((e) => e.dir === "in" && e.msg.method === "auth/status_update").map((e) => e.msg.params?.state).pop() ?? null;
      await c.stop(); save(`isolation-${name}`, [c], cwd);
      const home = extra.CODEX_HOME ?? join(extra.HOME, ".codex");
      out.credential_file = existsSync(join(home, "auth.json"));
      return out;
    };
    const home = (n) => { const d = mkdtempSync(join(tmpdir(), `codex-home-${n}-`)); chmodSync(d, 0o700); return d; };
    const [a, b] = await Promise.all([person("person-a", { HOME: process.env.HOME, CODEX_HOME: home("a") }), person("person-b", { HOME: home("b-user"), CODEX_HOME: home("b") })]);
    const bare = await person("no-config-home", { HOME: home("c-user") });
    const out = (r) => r.quota === -32000 && r.session === -32000 && r.auth === "unauthenticated" && !r.credential_file;
    row("11", { adapter: out(a) && out(b), note: "own config home is honored; the signed-in side of a per-person home needs that person's own sign-in" });
    row("12", { adapter: out(a) && out(b) && out(bare), note: "no fallback to the computer user's login: not in the keychain, not in the home folder" });
    row("13", { adapter: a.pid !== b.pid && out(a) && out(b), note: "two processes at once, each with its own config home" });
    return { a, b, bare };
  },
  /** Rows 14 and 16: what Codex does with a second prompt while a turn runs, cancel then prompt in the same session, and every approval preset set mid-session.
   *  No prompt is ever sent while the full access preset is set: it is set, read back and set to read-only again. */
  async steer() {
    const cwd = scratch("steer"); const c = new Client(cwd); await c.init();
    const made = await c.req("session/new", { cwd, mcpServers: [] }); const sid = made.sessionId;
    await setOpt(c, sid, "reasoning_effort", "low"); await setOpt(c, sid, "mode", "workspace-write");
    const settle = (p) => p.then((v) => ({ ok: true, stopReason: v.r.stopReason, said: text(v.updates).slice(0, 200) }), (e) => ({ ok: false, error: e.message, code: e.rpc?.code ?? null }));
    const first = settle(c.prompt(sid, "Run the shell command `sleep 25` and then reply with the single word marlow.", 90_000));
    await new Promise((r) => setTimeout(r, 8000));
    const at = Date.now();
    const second = settle(c.prompt(sid, "Stop that. Reply with the single word steered.", 60_000));
    const early = await Promise.race([second.then((v) => ({ which: "second", ...v })), first.then((v) => ({ which: "first", ...v })), new Promise((r) => setTimeout(() => r({ which: "neither" }), 10_000))]);
    const secondWithin10s = early.which === "second" ? { ...early, after_ms: Date.now() - at } : null;
    c.notify("session/cancel", { sessionId: sid });
    const [one, two] = await Promise.all([first, second]);
    const after = await settle(c.prompt(sid, "Which shell command did I ask you to run at the start? Reply with only the command.", 90_000));
    const modes = {};
    for (const value of ["read-only", "workspace-write", "agent-full-access", "read-only"]) { try { const r = await setOpt(c, sid, "mode", value); modes[value] = (r?.configOptions ?? []).find((o) => o.id === "mode")?.currentValue ?? "accepted"; } catch (e) { modes[value] = `refused: ${e.message}`; } }
    const plan = {};
    for (const value of ["plan", "default"]) { try { const r = await setOpt(c, sid, "collaboration_mode", value); plan[value] = (r?.configOptions ?? []).find((o) => o.id === "collaboration_mode")?.currentValue ?? "accepted"; } catch (e) { plan[value] = `refused: ${e.message}`; } }
    const pid = c.pid; await c.stop(); await new Promise((r) => setTimeout(r, 1000)); save("steer", [c], cwd);
    const facts = { first: one, second: two, second_answered_while_first_ran: secondWithin10s, after_cancel: after, history_kept: /sleep/.test(after.said ?? ""), modes, plan, process_gone: !alive(pid) };
    row("14", { adapter: facts.history_kept && after.ok && facts.process_gone, steer_inside_a_turn: !!secondWithin10s && secondWithin10s.ok, ...facts });
    row("16", { adapter: modes["workspace-write"] === "workspace-write" && modes["agent-full-access"] === "agent-full-access" && modes["read-only"] === "read-only" && plan.plan === "plan" && plan.default === "default", modes, plan });
    return facts;
  },
  /** Row 19, one fact for the fence design: macOS cannot start a sandbox inside a sandbox. Does a Codex command still run when the adapter itself is started
   *  inside one (an allow-everything profile here, so only the nesting is tested)? The preset is workspace-write, which runs commands in Codex's own sandbox. */
  async fenced() {
    const wrapped = { cmd: "/usr/bin/sandbox-exec", args: ["-p", "(version 1)(allow default)", bin] };
    const run = async (name, env, mode, answerKind) => {
      const cwd = scratch(name); const c = new Client(cwd, { ...wrapped, env }); await c.init();
      const made = await c.req("session/new", { cwd, mcpServers: [] }); const sid = made.sessionId;
      const offered = (made.configOptions ?? []).find((o) => o.id === "mode")?.options?.map((o) => o.value) ?? [];
      await setOpt(c, sid, "reasoning_effort", "low"); await setOpt(c, sid, "mode", mode);
      c.answer = (options) => options.find((o) => o.kind === answerKind)?.optionId ?? null;
      const t = await c.prompt(sid, "Run the shell command `echo fence-7731 > made.txt` once. Then reply with the single word ran if it worked, or failed if it did not. Do not try another way.", 120_000);
      await c.stop(); save(name, [c], cwd);
      const calls = t.updates.filter((u) => u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update").map((u) => `${u.sessionUpdate}:${u.status ?? ""}`);
      return { mode, offered, file_made: existsSync(join(cwd, "made.txt")), said: text(t.updates).slice(0, 80), calls, asks: c.asks.length, ask_options: (c.asks[0]?.options ?? []).map((o) => `${o.kind}:${o.name}`) };
    };
    // Codex's own sandbox inside another sandbox: the command cannot start.
    const own = await run("fenced", {}, "workspace-write", "reject_once");
    // The adapter's host sandbox preset (offered only with CODEX_ACP_EXTERNAL_SANDBOX=true): Codex starts no sandbox of its own and asks before a command or an edit.
    const host = await run("fenced-host", { CODEX_ACP_EXTERNAL_SANDBOX: "true" }, "external-sandbox", "allow_once");
    const denied = await run("fenced-host-deny", { CODEX_ACP_EXTERNAL_SANDBOX: "true" }, "external-sandbox", "reject_once");
    const facts = { own, host, denied };
    row("19", { nested_own_sandbox_command_ran: own.file_made, host_sandbox_preset_offered: host.offered.includes("external-sandbox"), host_sandbox_asks_then_runs: host.asks > 0 && host.file_made, host_sandbox_deny_holds: denied.asks > 0 && !denied.file_made, nested: facts });
    return facts;
  },
  /** Row 19, a first look inside the fence runtime itself (set MAIPAI_SRT to its `srt` program). The settings follow the shape lib/codingFence.ts builds on the
   *  fence branch: reads denied under every user home, re-opened for the session folder, the person's own config home and the adapter. No login exists in the
   *  throwaway person home, so no turn runs and no quota is used: this shows the adapter starts and offers the host sandbox preset there, that the computer
   *  user's own Codex folder cannot even be listed, and that Codex still answers "not signed in" (it found no other login). */
  async srt() {
    const srt = process.env.MAIPAI_SRT?.trim(); if (!srt || !existsSync(srt)) return { skipped: "set MAIPAI_SRT to the fence runtime's srt program" };
    const cwd = scratch("srt"); const base = realpathSync(mkdtempSync(join(tmpdir(), "codex-check-person-")));
    for (const d of ["home", "claude", "codex"]) mkdirSync(join(base, d), { mode: 0o700 });
    const other = realpathSync(mkdtempSync(join(tmpdir(), "codex-check-other-"))); writeFileSync(join(other, "canary.txt"), "not-yours\n");
    const nodeRoot = dirname(dirname(realpathSync(process.execPath)));
    const settingsFile = join(realpathSync(mkdtempSync(join(tmpdir(), "codex-check-fence-"))), "settings.json");
    writeFileSync(settingsFile, JSON.stringify({ network: { allowedDomains: ["api.openai.com", "chatgpt.com", "auth.openai.com"], deniedDomains: [] },
      filesystem: { denyRead: ["/Users", "/Volumes", "/home", other], allowRead: [cwd, join(base, "home"), join(base, "claude"), join(base, "codex"), acpDir, realpathSync(acpDir), nodeRoot], allowWrite: [cwd, join(base, "home"), join(base, "claude"), join(base, "codex")], denyWrite: [] } }), { mode: 0o600 });
    const inFence = (cmd, args) => new Promise((resolve) => { const ch = spawn(srt, ["-s", settingsFile, "--", cmd, ...args], { stdio: ["ignore", "pipe", "pipe"] }); let out = ""; ch.stdout.on("data", (d) => { out += d; }); ch.on("exit", (code) => resolve({ code, out })); ch.on("error", () => resolve({ code: -1, out: "" })); });
    const canary = await inFence("/bin/cat", [join(other, "canary.txt")]);
    const ownerCodex = await inFence("/bin/ls", [join(homedir(), ".codex")]);
    const ownFolder = await inFence("/bin/cat", [join(cwd, "hello.txt")]);
    const env = { PATH: process.env.PATH, HOME: join(base, "home"), CODEX_HOME: join(base, "codex"), TMPDIR: process.env.TMPDIR ?? "/tmp", CODEX_ACP_EXTERNAL_SANDBOX: "true" };
    const c = new Client(cwd, { cmd: srt, args: ["-s", settingsFile, "--", bin], env, exactEnv: true });
    let init = null, quota = null, made = null;
    try { init = await c.init(); } catch (e) { init = { error: e.message }; }
    try { quota = await c.req("quota/status", {}, 30_000); } catch (e) { quota = { error: e.message, code: e.rpc?.code ?? null }; }
    try { made = await c.req("session/new", { cwd, mcpServers: [] }, 60_000); } catch (e) { made = { error: e.message, code: e.rpc?.code ?? null }; }
    const auth = c.log.filter((e) => e.dir === "in" && e.msg.method === "auth/status_update").map((e) => e.msg.params?.status ?? e.msg.params?.state ?? null).at(-1) ?? null;
    await c.stop(); save("srt", [c], cwd);
    const facts = { adapter_started: !!init?.agentCapabilities, quota, session: made?.sessionId ? { modes: (made.configOptions ?? []).find((o) => o.id === "mode")?.options?.map((o) => o.value) } : made, auth,
      canary_read: canary.code === 0 && canary.out.includes("not-yours"), computer_user_codex_folder_listed: ownerCodex.code === 0, own_folder_read: ownFolder.code === 0 && ownFolder.out.includes("hello"),
      login_file_in_person_home: existsSync(join(base, "codex", "auth.json")), stderr_tail: c.stderr.split(homedir()).join("/home/person").slice(-300) };
    row("19", { srt_first_look: facts.adapter_started && !facts.canary_read && !facts.computer_user_codex_folder_listed && facts.own_folder_read && !facts.login_file_in_person_home, srt: facts });
    return facts;
  },
  /** Row 15: a note and a picture attached to a prompt as the protocol's own blocks (the adapter reports image and embedded context). */
  async attach() {
    const cwd = scratch("attach"); const c = new Client(cwd); const init = await c.init();
    const made = await c.req("session/new", { cwd, mcpServers: [] }); const sid = made.sessionId;
    await setOpt(c, sid, "reasoning_effort", "low"); await setOpt(c, sid, "mode", "read-only");
    const from = c.updates.length;
    const r = await c.req("session/prompt", { sessionId: sid, prompt: [
      { type: "text", text: "Two things are attached: a note and a picture that is one flat color. Reply with exactly two words: the word in the note, then the color." },
      { type: "resource", resource: { uri: "file:///workspace/note.txt", mimeType: "text/plain", text: "juniper" } },
      { type: "image", mimeType: "image/png", data: flatPng(255, 0, 0).toString("base64") },
    ] }, 120_000);
    const said = text(c.updates.slice(from)).toLowerCase();
    await c.stop(); save("attach", [c], cwd);
    const facts = { capabilities: init?.agentCapabilities?.promptCapabilities ?? null, said: said.slice(0, 80), note_read: said.includes("juniper"), image_seen: said.includes("red"), stop_reason: r.stopReason };
    row("15", { adapter: facts.note_read && facts.image_seen, ...facts });
    return facts;
  },
};

/** A 16 by 16 picture of one color, made here so no picture file is kept in the repo. */
function flatPng(r, g, b) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0); return Buffer.concat([len, body, crc]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(16, 0); head.writeUInt32BE(16, 4); head[8] = 8; head[9] = 2;
  const line = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: 16 }, () => Buffer.from([r, g, b])))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: 16 }, () => line)))), chunk("IEND", Buffer.alloc(0))]);
}

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios);
const report = {};
for (const name of wanted) {
  if (!scenarios[name]) { console.error(`Unknown scenario ${name}. Use one of: ${Object.keys(scenarios).join(", ")}.`); process.exit(2); }
  try { report[name] = await scenarios[name](); } catch (e) { report[name] = { error: e.message, rpc: e.rpc ?? null }; }
}
verdict.adapter = "@agentclientprotocol/codex-acp"; verdict.checked_at = new Date().toISOString();
writeFileSync(verdictFile, JSON.stringify(verdict, null, 1) + "\n");
console.log(JSON.stringify({ report, rows: verdict.rows }, null, 1));
process.exit(0);
