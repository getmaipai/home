// P2-T3 stage B: the outside agents (Claude Code, Codex) through one ACP client, plus the mapping from ACP updates to spec CodingEvents.
//
// What each adapter really does was measured in the Phase 2 spikes (2026-12-25/26, notes phase2-spikes.md): codex-acp and claude-agent-acp ask for permission
// and report usage; pi-acp (community) NEVER asks, has no per-turn usage and passes no MCP tool. So Pi is NOT routed through ACP: the local coder and the
// Claude API worker (Pi with the person's key) stay on the Pi rpc path in lib/codingPi.ts, which keeps Home's own approval gate (decision recorded in
// ACP_WORKERS below and pinned by tests/codingAcp.test.ts).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { AcpClient, AcpError, type AcpLaunch, type AcpPermissionAsk } from "@/lib/codingAcpClient";
import type { CodingHost, CodingStreamEvent, PermissionRequest } from "@/lib/codingBridge";
import { CodingTurnError, type CodingAgent, type CodingTurnResult, type CodingWorker } from "@/lib/codingTurns";
import { listCodingEvents, recordCodingEvent } from "@/lib/codingEvents";
import { appendLogLine } from "@/lib/log";

/** The workers that run through ACP, with the adapter pinned to the exact version the spikes passed on. `@zed-industries/*` are deprecated renames. */
export const ACP_ADAPTERS = {
  "claude-code": { pkg: "@agentclientprotocol/claude-agent-acp", version: "0.119.2", bin: "claude-agent-acp", needs: "the Claude login on this computer" },
  codex: { pkg: "@agentclientprotocol/codex-acp", version: "2.18.0", bin: "codex-acp", needs: "the ChatGPT login on this computer" },
} as const;
export type AcpWorker = keyof typeof ACP_ADAPTERS;
export const ACP_WORKERS = Object.keys(ACP_ADAPTERS) as AcpWorker[];
/** Pi-based workers stay on the Pi rpc path: pi-acp has no permission asks, no MCP passthrough and only a context meter (spikes). */
export const PI_RPC_WORKERS = ["local", "claude-api"] as const satisfies readonly CodingWorker[];
/** The pinned pi-acp release the spikes tested; kept for the record and for a later re-test, not launched by Home. */
export const PI_ACP_PIN = { pkg: "pi-acp", version: "0.0.36" } as const;
/** Only these workers can be given a Home tool (the local sub-session tool) over MCP: pi-acp passes none. */
export const MCP_PASSTHROUGH_WORKERS: readonly CodingWorker[] = ["claude-code", "codex"];
export const usesAcp = (worker: string): worker is AcpWorker => (ACP_WORKERS as readonly string[]).includes(worker);

/** Where the adapters are installed: `<root>/node_modules/.bin/<bin>`. Home downloads them at install time, never at turn time. */
export function acpRoot(env: NodeJS.ProcessEnv = process.env): string { return env.MAIPAI_ACP_DIR?.trim() || join(dataDir, "acp"); }
export function acpLaunchFor(worker: AcpWorker, root: string = acpRoot()): AcpLaunch { return { cmd: join(root, "node_modules", ".bin", ACP_ADAPTERS[worker].bin), args: [] }; }
export const acpInstalled = (worker: AcpWorker, root: string = acpRoot()): boolean => existsSync(acpLaunchFor(worker, root).cmd);

/** ACP `session/update` to spec stream events. Pure; `open` keeps the tool calls a turn has started. */
export function mapAcpUpdate(update: Record<string, any>, open: Set<string> = new Set()): CodingStreamEvent[] {
  switch (update.sessionUpdate) {
    case "agent_message_chunk": { const text = update.content?.type === "text" ? String(update.content.text ?? "") : ""; return text ? [{ kind: "text_delta", detail: { text, channel: "answer" } }] : []; }
    case "agent_thought_chunk": { const text = update.content?.type === "text" ? String(update.content.text ?? "") : ""; return text ? [{ kind: "text_delta", detail: { text, channel: "reasoning" } }] : []; }
    case "tool_call": {
      const id = String(update.toolCallId ?? ""); if (!id) return [];
      const meta = update._meta?.claudeCode ?? {};
      // Claude Code's native helpers: the Agent (Task) tool is a helper; its own calls name it as their parent. The handback marker is not shown.
      if (meta.toolName === "SubagentHandback") return [];
      if (meta.toolName === "Agent" || meta.toolName === "Task") {
        open.add(`helper:${id}`);
        const task = typeof update.rawInput?.description === "string" ? update.rawInput.description : typeof update.rawInput?.prompt === "string" ? update.rawInput.prompt : undefined;
        return [{ kind: "helper_start", detail: { helper_id: id.slice(0, 200), name: String(update.title ?? meta.toolName).slice(0, 200), ...(task ? { task: task.slice(0, 2000) } : {}) } }];
      }
      const parent = typeof meta.parentToolUseId === "string" && open.has(`helper:${meta.parentToolUseId}`) ? meta.parentToolUseId : null;
      open.add(id);
      const start: CodingStreamEvent = { kind: "tool_start", detail: { tool_call_id: id.slice(0, 200), name: String(update.kind ?? update.title ?? "tool").slice(0, 200), ...(update.title ? { title: String(update.title).slice(0, 300) } : {}), ...(update.rawInput && typeof update.rawInput === "object" && !Array.isArray(update.rawInput) ? { input: update.rawInput } : {}), ...(parent ? { helper_id: parent.slice(0, 200) } : {}) } };
      return update.status === "completed" || update.status === "failed" ? [start, toolEnd(update, id, open)] : [start];
    }
    case "tool_call_update": {
      const id = String(update.toolCallId ?? ""); if (!id || (update.status !== "completed" && update.status !== "failed")) return [];
      if (open.has(`helper:${id}`)) {
        open.delete(`helper:${id}`);
        const summary = (Array.isArray(update.content) ? update.content : []).map((c: any) => c?.content?.type === "text" ? String(c.content.text ?? "") : "").filter(Boolean).join("\n").slice(-2000);
        return [{ kind: "helper_end", detail: { helper_id: id.slice(0, 200), status: update.status === "failed" ? "failed" : "done", ...(summary ? { summary } : {}) } }];
      }
      return open.has(id) ? [toolEnd(update, id, open)] : [];
    }
    case "plan": {
      const entries = (Array.isArray(update.entries) ? update.entries : []).map((e: any) => ({ text: String(e.content ?? e.text ?? "").slice(0, 500), status: e.status === "completed" || e.status === "in_progress" ? e.status : "pending" })).filter((e: { text: string }) => e.text);
      return [{ kind: "plan_update", detail: { entries } }];
    }
    default: return []; // user_message_chunk (history replay), usage_update (context meter), session_info_update, available_commands_update
  }
}
function toolEnd(update: Record<string, any>, id: string, open: Set<string>): CodingStreamEvent {
  open.delete(id);
  const output = (Array.isArray(update.content) ? update.content : []).map((c: any) => c?.content?.type === "text" ? String(c.content.text ?? "") : "").filter(Boolean).join("\n");
  return { kind: "tool_end", detail: { tool_call_id: id.slice(0, 200), status: update.status === "failed" ? "error" : "ok", ...(output ? { output: output.slice(-4000) } : {}) } };
}

/** Claude Code reports its limit windows inside a usage update (`_meta["_claude/rateLimit"].unifiedWindows`); seconds since the epoch become an ISO time. Empty when it reported none, so the meter hides. */
export function limitsOfUpdate(update: Record<string, any>): { window: string; used_percent: number; resets_at?: string }[] {
  const windows = update?._meta?.["_claude/rateLimit"]?.unifiedWindows;
  if (!windows || typeof windows !== "object") return [];
  const out: { window: string; used_percent: number; resets_at?: string }[] = [];
  for (const [name, w] of Object.entries<any>(windows)) {
    const u = Number(w?.utilization); if (!Number.isFinite(u) || !name) continue;
    const at = Number(w?.resetsAt);
    out.push({ window: name.slice(0, 40), used_percent: Math.min(100, Math.max(0, Math.round(u * 1000) / 10)), ...(Number.isFinite(at) && at > 0 ? { resets_at: new Date(at * 1000).toISOString() } : {}) });
  }
  return out;
}

/** Per-turn usage from an ACP PromptResponse (codex-acp reports `usage`; the claude adapter reports it when signed in). Absent means the agent reported none. */
export function usageOfResponse(response: any): { input_tokens: number; output_tokens: number; cached_tokens?: number } | null {
  const u = response?.usage; if (!u || typeof u !== "object") return null;
  const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
  const cached = n(u.cachedReadTokens ?? u.cachedRead);
  return { input_tokens: n(u.inputTokens ?? u.input), output_tokens: n(u.outputTokens ?? u.output), ...(cached ? { cached_tokens: cached } : {}) };
}

/** What Home's brake sees for an ACP permission ask. Anything not plainly a read or an edit is a command, the strictest. */
export function permissionRequestOf(ask: AcpPermissionAsk): PermissionRequest {
  const kind = ask.toolCall?.kind ?? "";
  const raw = ask.toolCall?.rawInput ?? {};
  const command = typeof raw.command === "string" ? raw.command : Array.isArray(raw.command) ? raw.command.join(" ") : ask.toolCall?.title;
  const path = typeof raw.path === "string" ? raw.path : typeof raw.file_path === "string" ? raw.file_path : undefined;
  if (kind === "read" || kind === "search") return { effect: "read", ...(path ? { detail: { path } } : {}) };
  if (kind === "edit" || kind === "delete" || kind === "move") return { effect: "file_write", detail: { path: path ?? ask.toolCall?.title ?? "" } };
  if (kind === "fetch") return { effect: "host_new", detail: { host: typeof raw.url === "string" ? raw.url : ask.toolCall?.title } };
  return { effect: "command", detail: { command: command ?? "" } };
}
/** The option id to send back: allow_once for a yes, reject_once for a no. `allow_always` is never picked for the person: each ask stays its own decision. */
export function optionFor(options: AcpPermissionAsk["options"], allow: boolean): string | null {
  const want = allow ? "allow_once" : "reject_once";
  return options.find((o) => o.kind === want)?.optionId ?? (allow ? null : options.find((o) => o.kind.startsWith("reject"))?.optionId ?? null);
}

const SESSION_TAG = "acp_session:";
/** The adapter's own session id for a Home session, kept as a `state` line of the person's trail so a later turn (even after a restart) can load it. */
export interface AcpSessionStore { get(personId: string, sessionId: string): string | null; set(personId: string, sessionId: string, acpSessionId: string): void }
export const trailSessionStore: AcpSessionStore = {
  get: (personId, sessionId) => { const hit = listCodingEvents(personId, sessionId).filter((e) => e.kind === "state" && typeof (e.detail as any)?.reason === "string" && (e.detail as any).reason.startsWith(SESSION_TAG)).pop(); return hit ? String((hit.detail as any).reason).slice(SESSION_TAG.length) : null; },
  set: (personId, sessionId, acpSessionId) => { recordCodingEvent({ sessionId, personId, kind: "state", detail: { state: "working", reason: `${SESSION_TAG}${acpSessionId}` } }); },
};

export interface AcpAgentDeps {
  worker: AcpWorker;
  launch?: () => AcpLaunch;
  /** The folder the agent works in for a session. */
  workspaceOf(input: { personId: string; sessionId: string }): string;
  /** Who owns a session; null when it is gone. */
  personOf(sessionId: string): string | null;
  /** The one adult check for an outside credential (track 6: mayHaveExternalCredential). A child or a teen never reaches an outside agent. */
  mayUseOutside(personId: string): boolean;
  store?: AcpSessionStore;
  env?: NodeJS.ProcessEnv;
}

/** What an adapter program may see: no hub secrets, only what a command line tool and its own login need. */
const ENV_KEEP = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "TERM", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "SSL_CERT_FILE", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];
export function adapterEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ENV_KEEP) if (typeof source[key] === "string") out[key] = source[key]!;
  return out;
}

export function createAcpAgent(deps: AcpAgentDeps): CodingAgent {
  const adapter = ACP_ADAPTERS[deps.worker];
  const launch = deps.launch ?? (() => acpLaunchFor(deps.worker));
  const store = deps.store ?? trailSessionStore;
  return {
    ready: (sessionId) => {
      const person = sessionId ? deps.personOf(sessionId) : null;
      if (person && !deps.mayUseOutside(person)) return "Only adults can use this coding agent. Ask an adult in your home to start the session.";
      if (!deps.launch && !acpInstalled(deps.worker)) return `This coding agent is not installed on this home yet. Ask an admin to finish the setup in Settings, Accounts, then try again (it needs ${adapter.needs}).`;
      return null;
    },
    async runTurn(input): Promise<CodingTurnResult> {
      const personId = deps.personOf(input.sessionId); if (!personId) throw new Error("session_missing");
      if (!deps.mayUseOutside(personId)) throw new CodingTurnError("no_access");
      const cwd = deps.workspaceOf({ personId, sessionId: input.sessionId });
      const open = new Set<string>();
      const host: CodingHost = input.host;
      let asks = 0; let acpId = ""; let live = false; let limits: ReturnType<typeof limitsOfUpdate> = [];
      const client = new AcpClient(launch(), {
        cwd, env: adapterEnv(deps.env ?? process.env),
        handlers: {
          onUpdate: (u) => { if (!live) return; if ((u as any).sessionUpdate === "usage_update") { const found = limitsOfUpdate(u as Record<string, any>); if (found.length) limits = found; } for (const e of mapAcpUpdate(u as Record<string, any>, open)) host.stream?.(e); },
          onPermission: async (ask) => {
            const request = permissionRequestOf(ask); const id = `${input.turnId}-${++asks}`;
            host.stream?.({ kind: "approval_ask", detail: { request_id: id, ...(ask.toolCall?.toolCallId ? { tool_call_id: String(ask.toolCall.toolCallId).slice(0, 200) } : {}), what: String(request.detail?.command ?? request.detail?.path ?? request.detail?.host ?? request.effect).slice(0, 1000) || request.effect, options: [{ id: "allow", label: "Allow once" }, { id: "reject", label: "Deny" }] } });
            // The ask goes through Home's own brake and card; the adapter's `allow_always` is never offered back.
            const answer = await host.permit(request);
            return optionFor(ask.options, answer === "allow");
          },
        },
      });
      const stop = (): void => { if (acpId) client.notify("session/cancel", { sessionId: acpId }); else void client.close(); };
      input.signal.addEventListener("abort", stop, { once: true });
      try {
        const init = await client.initialize();
        const prior = store.get(personId, input.sessionId);
        let loaded = false;
        // A load replays the old conversation as updates: they are ignored (`live` is still false), and a session the adapter no longer has starts a new one.
        if (prior && init.agentCapabilities?.loadSession) { try { await client.request("session/load", { sessionId: prior, cwd, mcpServers: [] }, 120_000); acpId = prior; loaded = true; } catch { /* fall through to a new session */ } }
        if (!loaded) { const made = await client.request<{ sessionId: string }>("session/new", { cwd, mcpServers: [] }, 120_000); acpId = made.sessionId; store.set(personId, input.sessionId, acpId); }
        // Claude Code asks for permission only in its default mode; the auto mode would run commands with no ask.
        if (deps.worker === "claude-code") { try { await client.request("session/set_mode", { sessionId: acpId, modeId: "default" }, 20_000); } catch { /* an adapter without modes already asks */ } }
        live = true;
        open.clear();
        if (input.signal.aborted) return {};
        const response = await client.request("session/prompt", { sessionId: acpId, prompt: [{ type: "text", text: input.message }] });
        const usage = usageOfResponse(response);
        if (usage) host.stream?.({ kind: "usage", detail: { ...usage, ...(limits.length ? { limits } : {}) } });
        if (response?.stopReason === "refusal") throw new CodingTurnError("model_refused");
        return usage ? { usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens } } : {};
      } catch (error) {
        if (input.signal.aborted) return {};
        if (error instanceof CodingTurnError) throw error;
        // -32000 is the adapters' "authentication required": say so plainly, without the adapter's text.
        if (error instanceof AcpError && error.code === -32000) throw new CodingTurnError("no_access");
        appendLogLine(`coding acp_failed worker=${deps.worker} session=${input.sessionId} reason=${error instanceof AcpError ? "protocol" : "error"}`);
        throw new CodingTurnError("agent_exit");
      } finally {
        input.signal.removeEventListener("abort", stop);
        await client.close();
      }
    },
  };
}
