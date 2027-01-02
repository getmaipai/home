// P2-T3 stage B: one ACP client (Agent Client Protocol, ndjson JSON-RPC over stdio). It speaks to a spawned adapter program and nothing else:
// it holds no login or key. It mirrors the spike client (data-scratch spikes, 2026-12-26): `initialize`, `session/new|load`, `session/prompt`, `session/cancel`,
// agent notifications `session/update` and the agent's request `session/request_permission`.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export interface AcpLaunch { cmd: string; args: string[]; env?: Record<string, string> }
export interface AcpPermissionOption { optionId: string; kind: string; name?: string }
export interface AcpPermissionAsk { sessionId?: string; toolCall?: { toolCallId?: string; title?: string; kind?: string; rawInput?: Record<string, unknown> }; options: AcpPermissionOption[] }
export interface AcpHandlers {
  onUpdate?(update: Record<string, unknown>): void;
  /** Any other notification the agent sends (no id): the method name and its params. Only named quota methods are read by the caller; the rest is dropped there. */
  onNotification?(method: string, params: Record<string, unknown>): void;
  /** Answers an ask with the chosen option id, or null to cancel the ask. */
  onPermission?(ask: AcpPermissionAsk): Promise<string | null>;
  onExit?(code: number | null): void;
}
export class AcpError extends Error { constructor(message: string, readonly code?: number) { super(message); this.name = "AcpError"; } }

export class AcpClient {
  private child: ChildProcessWithoutNullStreams;
  private nextId = 0;
  private buffer = "";
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private closed = false;
  stderrTail = "";
  readonly exited: Promise<number | null>;
  private settleExit: (code: number | null) => void = () => undefined;
  handlers: AcpHandlers;

  constructor(launch: AcpLaunch, opts: { cwd: string; env?: Record<string, string | undefined>; handlers?: AcpHandlers }) {
    this.handlers = opts.handlers ?? {};
    this.child = spawn(launch.cmd, launch.args, { cwd: opts.cwd, env: { ...(opts.env ?? process.env), ...(launch.env ?? {}) } as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8"); this.child.stderr.setEncoding("utf8");
    this.child.stdin.on("error", () => { /* a dead child is reported through its exit or spawn error */ });
    this.child.stderr.on("data", (d) => { this.stderrTail = (this.stderrTail + String(d)).slice(-2000); });
    this.child.stdout.on("data", (d) => this.feed(String(d)));
    this.exited = new Promise((resolve) => { this.settleExit = resolve; this.child.on("exit", (code) => { this.closed = true; for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new AcpError("The agent program stopped.")); } this.pending.clear(); this.handlers.onExit?.(code); resolve(code); }); });
    // A failed spawn (no program, no folder) never emits `exit`: close the client and fail whatever waits.
    this.child.on("error", () => { this.closed = true; for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new AcpError("The agent program could not start.")); } this.pending.clear(); this.handlers.onExit?.(null); this.settleExit(null); });
  }

  private feed(chunk: string): void {
    this.buffer += chunk; let at: number;
    while ((at = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, at).trim(); this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      let msg: any; try { msg = JSON.parse(line); } catch { continue; }
      this.onMessage(msg);
    }
  }
  private send(obj: unknown): void { if (!this.closed) this.child.stdin.write(`${JSON.stringify(obj)}\n`); }
  private onMessage(m: any): void {
    if (m.id !== undefined && m.method === undefined) {
      const p = this.pending.get(m.id); if (!p) return;
      this.pending.delete(m.id); clearTimeout(p.timer);
      if (m.error) p.reject(new AcpError(String(m.error.message ?? "error"), typeof m.error.code === "number" ? m.error.code : undefined)); else p.resolve(m.result);
      return;
    }
    if (m.method === "session/update") { try { this.handlers.onUpdate?.(m.params?.update ?? {}); } catch { /* a bad handler never stops the stream */ } return; }
    if (m.method === "session/request_permission") {
      const ask = m.params as AcpPermissionAsk;
      const reply = (optionId: string | null): void => this.send({ jsonrpc: "2.0", id: m.id, result: { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } } });
      if (!this.handlers.onPermission) return reply(null);
      this.handlers.onPermission(ask).then(reply, () => reply(null));
      return;
    }
    if (m.id === undefined && typeof m.method === "string") { try { this.handlers.onNotification?.(m.method, (m.params ?? {}) as Record<string, unknown>); } catch { /* a bad handler never stops the stream */ } return; }
    // Files and terminals are not offered: the agent works in its own folder with its own tools.
    if (m.id !== undefined) this.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } });
  }
  request<T = any>(method: string, params: unknown, timeoutMs = 30 * 60_000): Promise<T> {
    if (this.closed) return Promise.reject(new AcpError("The agent program is not running."));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new AcpError(`No answer to ${method}.`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  notify(method: string, params: unknown): void { this.send({ jsonrpc: "2.0", method, params }); }
  /** `backgroundTasks`: ask the adapter to report its background commands (Claude Code's `asyncTasks` extension). */
  initialize(backgroundTasks = false): Promise<{ agentCapabilities?: Record<string, any>; authMethods?: { id: string }[] }> {
    const _meta = backgroundTasks ? { _meta: { jetbrains: { air: { version: 1, capabilities: ["asyncTasks"] } } } } : {};
    return this.request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ..._meta }, clientInfo: { name: "maipai-home", version: "1" } }, 60_000);
  }
  async close(): Promise<void> {
    if (this.closed) return;
    try { this.child.stdin.end(); } catch { /* already closed */ }
    const kill = setTimeout(() => this.child.kill("SIGTERM"), 1500);
    await Promise.race([this.exited, new Promise((r) => setTimeout(r, 4000))]);
    clearTimeout(kill); if (!this.closed) this.child.kill("SIGKILL");
  }
}
