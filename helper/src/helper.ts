// The channel and the sessions. The helper dials the hub, runs the pinned agent for a named folder inside the sandbox, and ends it on a stop
// from the hub, a stop on this computer (which needs no hub) or a revoked key. Logs hold session ids, reason codes and durations only.
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hasAgentConfig, piRun } from "./agent";
import { turnDesktopOff } from "./desktop";
import { resolveFolder, touches } from "./folders";
import { folderLook, folderOp, type FolderAsk, type Run } from "./history";
import { gatewayProxy, onThisComputer, tlsFor } from "./hub";
import type { Keys } from "./keychain";
import { findSandbox, probeSandbox, sandboxArgv, toolPath, type Box } from "./sandbox";
import { effectiveLevel, offeredCeiling } from "./levels";
import { WHOLE_MACHINE } from "../../backend/src/lib/wholeMachine";
import { BWRAP_HINT, findBwrap, openLinuxSandbox, probeLinux } from "./linux";
import { readJson, type State } from "./state";
import { verifyAgent } from "./update";

export interface HelperOptions { state: State; keys: Keys; rootKeys: string[]; sandboxPath?: string; platform?: NodeJS.Platform; dropGraceMs?: number; log?: (line: string) => void }
interface Session { pid: number; ended?: "stopped" | "hub" | "unpaired"; gone?: Promise<void> }
/** Protocol 2: the agent is Pi, one process per round. `env` is what the hub asks Pi to run with, filtered here to the names in agent.ts. */
interface RunFrame { t: "run"; engine?: string; protocol?: number; session_id: string; folder: string; level?: string; hub_data?: boolean; protected?: unknown; message: string; continue: boolean; env?: unknown }
export const PROTOCOL = 4;
/** Restore points and read-only looks for a session's folder (history.ts). */
interface FolderFrame extends FolderAsk { t: "folder"; id: string; folder: string; level?: string; hub_data?: boolean; protected?: unknown }

/** The process group and everything that descends from it, so a child that made its own group goes too. */
function processes(): number[][] {
  if (process.platform !== "linux") return Bun.spawnSync(["/bin/ps", "-A", "-o", "pid=,ppid=,pgid="]).stdout.toString().trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  // Read from /proc: not every Linux has a `ps` with these columns. After the name's ")": state, parent, group.
  return readdirSync("/proc").filter((d) => /^\d+$/.test(d)).flatMap((d) => {
    try {
      const stat = readFileSync(`/proc/${d}/stat`, "utf8");
      const [, parent, group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return [[Number(d), Number(parent), Number(group)]];
    } catch { return []; }
  });
}

export function killTree(pid: number): void {
  if (!(pid > 1)) return;
  const rows = processes();
  const doomed = new Set(rows.filter(([p, , g]) => p === pid || g === pid).map(([p]) => p!));
  for (let grew = true; grew; ) { grew = false; for (const [p, parent] of rows) if (doomed.has(parent!) && !doomed.has(p!)) { doomed.add(p!); grew = true; } }
  for (const target of [-pid, ...doomed]) { try { process.kill(target, "SIGKILL"); } catch { /* already gone */ } }
}

/** The stop key and `stop` command: no call to the hub. It tells a running helper, ends any agent still standing, and records the stop to send. */
export async function stopLocally(state: State): Promise<string[]> {
  turnDesktopOff(state);
  const marks = state.sessions();
  for (const mark of marks) state.addPendingStop(mark.id);
  const daemon = readJson<{ pid: number }>(join(state.dir, "daemon.json"));
  if (daemon?.pid && marks.length) { try { process.kill(daemon.pid, "SIGUSR1"); await Bun.sleep(150); } catch { /* not running */ } }
  for (const mark of marks) { killTree(mark.pgid); state.removeSession(mark.id); }
  return marks.map((m) => m.id);
}

export function createHelper(options: HelperOptions) {
  const { state, keys } = options;
  const log = options.log ?? (() => {});
  const sessions = new Map<string, Session>();
  /** A run waiting for the same session's previous agent to die. A stop takes it out. */
  const waiting = new Map<string, RunFrame>();
  const queued: Record<string, unknown>[] = [];
  let socket: WebSocket | null = null;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const open = () => socket?.readyState === WebSocket.OPEN;
  const send = (frame: Record<string, unknown>): void => {
    if (open()) socket!.send(JSON.stringify(frame));
    else if (frame.t !== "event") queued.push(frame);
  };
  const channelUrl = () => `${state.read().hub}/api/code/computers/channel`;
  /** 0 when the hub cannot be reached at all. */
  const status = async (key: string): Promise<number> =>
    fetch(channelUrl(), { headers: { "x-api-key": key }, redirect: "error", signal: AbortSignal.timeout(2000), ...tlsFor(state.read().ca) }).then((r) => r.status, () => 0);
  /** A socket can look open for a while after the hub is gone, and the protocol has no acknowledgement: a stop is crossed off only when the hub
   * also answers a plain request afterwards. Sending one twice is harmless. */
  const flush = async (): Promise<void> => {
    if (!open()) return;
    const through = socket;
    for (const frame of queued.splice(0)) send(frame);
    const stops = state.pendingStops();
    if (!stops.length) return;
    for (const id of stops) send({ t: "stopped", session_id: id });
    const key = await keys.get();
    const answer = key ? await status(key) : 0;
    if (answer && answer !== 401 && socket === through && open()) for (const id of stops) state.removePendingStop(id);
  };

  const end = (id: string, why: NonNullable<Session["ended"]>): void => {
    const session = sessions.get(id);
    if (!session || session.ended) return;
    session.ended = why;
    if (why === "stopped") state.addPendingStop(id);
    killTree(session.pid);
    log(`session=${id} ended=${why}`);
  };
  const endAll = (why: NonNullable<Session["ended"]>): void => { for (const id of [...sessions.keys()]) end(id, why); };
  const onStopSignal = (): void => { endAll("stopped"); void flush(); };

  async function unpair(): Promise<void> {
    closed = true;
    endAll("unpaired");
    turnDesktopOff(state);
    await keys.remove();
    const { folders, ceiling } = state.read();
    state.write({ folders, ceiling });
    socket?.close();
    log("Unpaired. Pair this computer again from the hub.");
  }

  async function run(frame: RunFrame): Promise<void> {
    const id = frame.session_id;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
    // The hub sends a run only when it holds no other one for this session, so an agent still here is a leftover: end it, then start.
    const held = sessions.get(id);
    if (held) {
      waiting.set(id, frame);
      end(id, "hub");
      await held.gone;
      if (waiting.get(id) !== frame || closed) return;
      waiting.delete(id);
    }
    const refuse = (reason: string): void => { log(`session=${id} refused=${reason}`); send({ t: "refused", session_id: id, reason }); };
    const { ceiling = "folders", hub: paired } = state.read();
    const level = effectiveLevel(frame.level, ceiling);
    // Held off: nothing runs unsandboxed here, whatever the hub or this computer's ceiling says.
    if (!WHOLE_MACHINE && (frame.level === "machine" || level === "machine")) return refuse("no_access");
    // Whole machine is never quietly run as something narrower, nor on a computer that did not open itself to it.
    if (frame.level === "machine" && level !== "machine") return refuse("over_ceiling");
    // Whole machine needs no folder; a named one must still be on the list.
    const folder = level === "machine" && frame.folder === "" ? homedir() : resolveFolder(state, frame.folder);
    if (!folder) return refuse("folder_not_allowed");
    if (frame.folder !== "" && hasAgentConfig(folder)) return refuse("agent_config");
    if (frame.engine !== "pi") return refuse("agent_unverified");
    if (typeof frame.message !== "string") return;
    const hidden = frame.hub_data === true || !Array.isArray(frame.protected) ? [] : frame.protected.filter((p): p is string => typeof p === "string" && p.startsWith("/"));
    // No sandbox can keep Home's data from a whole machine session, so on the hub's own computer it runs only with `hub_data`.
    if (level === "machine" && frame.hub_data !== true && (hidden.length > 0 || (paired && onThisComputer(paired)))) return refuse("hub_data_refused");
    if (level !== "machine" && touches(folder, hidden)) return refuse("hub_data_refused");
    const linux = (options.platform ?? process.platform) === "linux";
    const tool = level === "machine" ? null : linux ? findBwrap(options.sandboxPath) : findSandbox(options.sandboxPath);
    if (level !== "machine" && !tool) { if (linux) log(BWRAP_HINT); return refuse("sandbox_missing"); }
    const pinned = verifyAgent(state, options.rootKeys);
    if (!pinned) return refuse("agent_unverified");
    let gone = (): void => {};
    const session: Session = { pid: 0, gone: new Promise<void>((done) => { gone = done; }) };
    sessions.set(id, session);
    state.writeSession(id, { pgid: 0 });
    const began = Date.now();
    const { hub, ca } = state.read();
    const door = gatewayProxy(hub!, ca);
    let sandbox: Awaited<ReturnType<typeof openLinuxSandbox>> = null;
    try {
      const scratch = join(state.dir, "run", id);
      for (const sub of ["home", "tmp", "data", "cache", "config", "state"]) mkdirSync(join(scratch, sub), { recursive: true, mode: 0o700 });
      const box: Box = { tool: tool ?? "", folder, scratch, agent: pinned.path, hubPort: door.port, readOnly: level === "look" };
      // Whole machine has no sandbox: the card is the control, and the screen says so.
      const leak = level === "machine" ? null : linux ? await probeLinux(box) : await probeSandbox(box);
      if (leak) { if (linux) log(BWRAP_HINT); return refuse(leak); }
      // The hub ended this run itself and may already have the next one: a late answer would be taken for that one.
      if (session.ended === "hub") return;
      if (session.ended || closed) return refuse("stopped");
      const base = { PATH: toolPath(options.platform), HOME: join(scratch, "home"), TMPDIR: join(scratch, "tmp"), LANG: "en_US.UTF-8", XDG_DATA_HOME: join(scratch, "data"), XDG_CACHE_HOME: join(scratch, "cache"), XDG_CONFIG_HOME: join(scratch, "config"), XDG_STATE_HOME: join(scratch, "state") };
      const { env, argv: piArgv } = piRun({ agent: pinned.path, extensions: pinned.extensions, scratch, hubEnv: frame.env, message: frame.message, continued: frame.continue === true, door: door.port, base });
      if (linux && level !== "machine") { sandbox = await openLinuxSandbox(box); if (!sandbox) return refuse("sandbox_missing"); }
      const argv = level === "machine" ? piArgv : sandbox ? sandbox.wrap(piArgv) : sandboxArgv(box, piArgv);
      const child = spawn(argv[0]!, argv.slice(1), { cwd: folder, env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
      const exited = new Promise<number>((done) => { child.on("error", () => done(127)); child.on("close", (code) => done(code ?? 137)); });
      session.pid = child.pid ?? 0;
      state.writeSession(id, { pgid: session.pid });
      log(`session=${id} started`);
      // Pi prints one JSON event per line; the hub maps them and sees a blocked tool result as its question.
      let pending = "";
      child.stdout!.setEncoding("utf8");
      child.stdout!.on("data", (chunk: string) => {
        pending += chunk;
        let at: number;
        while ((at = pending.indexOf("\n")) >= 0) { const line = pending.slice(0, at); pending = pending.slice(at + 1); if (line.trim() && !session.ended) send({ t: "event", session_id: id, line }); }
      });
      const exit = await exited;
      killTree(session.pid);
      if (pending.trim() && !session.ended) send({ t: "event", session_id: id, line: pending });
      // A `stop` run from another process may have ended the agent before this one was told.
      if (!session.ended && state.pendingStops().includes(id)) session.ended = "stopped";
      if (session.ended === "stopped") void flush();
      else if (!session.ended) send({ t: "done", session_id: id, exit });
      log(`session=${id} exit=${exit} ms=${Date.now() - began}`);
    } catch {
      refuse("sandbox_missing");
    } finally {
      sandbox?.close();
      door.stop();
      sessions.delete(id);
      state.removeSession(id);
      gone();
    }
  }

  /** The same sandbox as an agent round, probed first, around each command of the ask. Nothing changes files while a round runs in that session or folder. */
  async function history(frame: FolderFrame): Promise<void> {
    const answer = (result: Record<string, unknown>): void => send({ t: "folder_result", id: frame.id, session_id: frame.session_id, ...result });
    const level = effectiveLevel(frame.level, state.read().ceiling ?? "folders");
    const folder = resolveFolder(state, frame.folder);
    // Looking is allowed at every level, including look only, and never in a folder that holds Home's own data without the grant for it.
    if (frame.op === "list" || frame.op === "search" || frame.op === "read") {
      const hidden = frame.hub_data === true || !Array.isArray(frame.protected) ? [] : frame.protected.filter((p): p is string => typeof p === "string" && p.startsWith("/"));
      const refused = !folder || !/^[A-Za-z0-9_-]{1,80}$/.test(frame.session_id) || touches(folder, hidden);
      return answer(refused ? { ok: false, reason: "failed", error: "That folder is not open for looking on your computer. Check it is still allowed there." } : { ...(await folderLook(folder!, frame)) });
    }
    // Look only writes nothing, not even a restore point.
    if (!folder || level === "look" || !/^[A-Za-z0-9_-]{1,80}$/.test(frame.session_id) || (frame.op === "restore" && sessions.has(frame.session_id))) return answer({ ok: false, reason: "failed" });
    const linux = (options.platform ?? process.platform) === "linux";
    const tool = linux ? findBwrap(options.sandboxPath) : findSandbox(options.sandboxPath);
    if (!tool) return answer({ ok: false, reason: "failed" });
    const scratch = join(state.dir, "history", frame.id.replace(/[^A-Za-z0-9_-]/g, ""));
    const door = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {}, open(s) { s.end(); } } });
    let sandbox: Awaited<ReturnType<typeof openLinuxSandbox>> = null;
    try {
      for (const sub of ["home", "tmp", "bin"]) mkdirSync(join(scratch, sub), { recursive: true, mode: 0o700 });
      const box: Box = { tool, folder, scratch, agent: join(scratch, "bin", "none"), hubPort: door.port };
      if (linux ? await probeLinux(box) : await probeSandbox(box)) return answer({ ok: false, reason: "failed" });
      if (linux) { sandbox = await openLinuxSandbox(box); if (!sandbox) return answer({ ok: false, reason: "failed" }); }
      const run: Run = async (argv, opts) => {
        const wrapped = sandbox ? sandbox.wrap(argv) : sandboxArgv(box, argv);
        const child = spawn(wrapped[0]!, wrapped.slice(1), { cwd: opts.cwd, env: { PATH: toolPath(options.platform), HOME: join(scratch, "home"), TMPDIR: join(scratch, "tmp"), LANG: "en_US.UTF-8", ...opts.env }, detached: true, stdio: ["ignore", "pipe", "ignore"] });
        let out = "";
        child.stdout!.setEncoding("utf8");
        child.stdout!.on("data", (chunk: string) => { out = (out + chunk).slice(-4_000_000); });
        const limit = setTimeout(() => killTree(child.pid ?? 0), 120_000);
        const exit = await new Promise<number>((done) => { child.on("error", () => done(127)); child.on("close", (code) => done(code ?? 137)); });
        clearTimeout(limit);
        return { exit, out };
      };
      answer({ ...(await folderOp(folder, frame, run)) });
    } catch {
      answer({ ok: false, reason: "failed" });
    } finally {
      sandbox?.close();
      door.stop(true);
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  function receive(text: string): void {
    let frame: { t?: unknown; session_id?: unknown };
    try { frame = JSON.parse(text); } catch { return; }
    if (frame?.t === "run") void run(frame as unknown as RunFrame);
    else if (frame?.t === "folder") void history(frame as unknown as FolderFrame);
    else if (frame?.t === "stop" && typeof frame.session_id === "string") { waiting.delete(frame.session_id); end(frame.session_id, "hub"); }
  }

  /** Resolves once connected, or once the hub is found unreachable (it keeps trying). Throws when the key is refused. */
  async function connect(): Promise<void> {
    const { hub, ca, folders, ceiling } = state.read();
    const key = await keys.get();
    if (!hub || !key) throw new Error("Unpaired. Run pair with a code from the hub.");
    const http = channelUrl();
    const opened = await new Promise<boolean>((done) => {
      const ws = new WebSocket(http.replace(/^http/, "ws"), { headers: { "x-api-key": key }, ...tlsFor(ca) } as unknown as string[]);
      ws.onopen = () => { socket = ws; ws.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, folders: folders.map((f) => f.name), ceiling: offeredCeiling(ceiling ?? "folders"), hub_host: onThisComputer(hub) })); void flush(); done(true); };
      ws.onmessage = (e) => { if (!closed) receive(String(e.data)); };
      ws.onerror = () => done(false);
      ws.onclose = (e) => {
        done(false);
        if (socket !== ws) return;
        socket = null;
        if (e.code === 4401) return void unpair();
        dropped();
        again();
      };
    });
    if (opened) return;
    // A WebSocket does not report the status of a refused upgrade, so ask plainly.
    if ((await status(key)) === 401) { await unpair(); throw new Error("Unpaired. The hub refused this computer's key. Pair it again from the hub."); }
    again();
  }
  /** The hub gives up a run the moment its channel drops, and can no longer stop it: end the agents that were running then. */
  function dropped(): void {
    const running = [...sessions];
    if (closed || !running.length) return;
    setTimeout(() => { for (const [id, session] of running) if (sessions.get(id) === session) end(id, "hub"); }, options.dropGraceMs ?? 5000);
  }
  function again(): void {
    if (closed) return;
    clearTimeout(retry);
    retry = setTimeout(() => void connect().catch(() => {}), 1000);
  }

  return {
    async start(): Promise<void> {
      process.on("SIGUSR1", onStopSignal);
      writeFileSync(join(state.dir, "daemon.json"), JSON.stringify({ pid: process.pid }), { mode: 0o600 });
      // Marks left by a helper that died: end what they point at.
      for (const mark of state.sessions()) { killTree(mark.pgid); state.removeSession(mark.id); }
      await connect();
    },
    async close(): Promise<void> {
      closed = true;
      clearTimeout(retry);
      endAll("stopped");
      for (let i = 0; sessions.size && i < 100; i++) await Bun.sleep(20);
      socket?.close();
      process.off("SIGUSR1", onStopSignal);
      rmSync(join(state.dir, "daemon.json"), { force: true });
    },
  };
}
