// P2-T3 stage B: the outside agents (Claude Code, Codex) through one ACP client, plus the mapping from ACP updates to spec CodingEvents.
//
// What each adapter really does was measured in the Phase 2 spikes (2026-12-25/26, notes phase2-spikes.md): codex-acp and claude-agent-acp ask for permission
// and report usage; pi-acp (community) NEVER asks, has no per-turn usage and passes no MCP tool. So Pi is NOT routed through ACP: the local coder and the
// Claude API worker (Pi with the person's key) stay on the Pi rpc path in lib/codingPi.ts, which keeps Home's own approval gate (decision recorded in
// ACP_WORKERS below and pinned by tests/codingAcp.test.ts).
import { openBackground } from "@/lib/codingBackground";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { personAgentEnv } from "@/lib/codingPersonHome";
import { AcpClient, AcpError, type AcpLaunch, type AcpPermissionAsk } from "@/lib/codingAcpClient";
import type { CodingHost, CodingStreamEvent, PermissionRequest } from "@/lib/codingBridge";
import { attachmentBlocks } from "@/lib/codingAttachments";
import { CodingTurnError, type CodingAgent, type CodingTurnResult, type CodingWorker } from "@/lib/codingTurns";
import { listCodingEvents, recordCodingEvent } from "@/lib/codingEvents";
import { appendLogLine } from "@/lib/log";
import { redactCredentials } from "@/lib/codingRedact";
import { acpChoicesOf, recordAcpChoices, recordContextMeter } from "@/lib/codingOutside";
import { closeAfterAbort, quietWatch } from "@/lib/codingWatchdog";
import { stackAdaptersRoot } from "@/lib/stackCodingTools";
import { FENCE_UNAVAILABLE_LINE, assertConfigAllowed, assertModeAllowed, fenceRefusalOf, type CodingFence } from "@/lib/codingFence";
import { recordNativeCommands } from "@/lib/codingNativeCommands";
import { helperStartRequest, isHomeToolAsk, type HomeToolTurn } from "@/lib/codingHomeToolSocket";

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

/** Where the adapters are: `<root>/node_modules/.bin/<bin>`. The Stack installs them with the coding component; Home downloads nothing.
 * Order: MAIPAI_ACP_DIR, then the Stack's newest ready adapter version, then Home's own folder (`<data dir>/acp`). */
export function acpRoot(env: NodeJS.ProcessEnv = process.env): string { return env.MAIPAI_ACP_DIR?.trim() || stackAdaptersRoot() || join(dataDir, "acp"); }
export function acpLaunchFor(worker: AcpWorker, root: string = acpRoot()): AcpLaunch { return { cmd: join(root, "node_modules", ".bin", ACP_ADAPTERS[worker].bin), args: [] }; }
/** The one sentence for "the coding agents are not here": the session start, the Codex offer and the status route all say it. */
export const CODING_COMPONENT_MISSING_LINE = "The coding component is not installed on this home yet, so Codex and Claude Code are off. Ask an admin to install the coding component with the Stack, then try again.";
/** The one readiness check for an adapter (its launcher is there); the status route reads this too. */
export const acpInstalled = (worker: AcpWorker, root: string = acpRoot()): boolean => existsSync(acpLaunchFor(worker, root).cmd);

type Diff = { path: string; added: number; removed: number };
/** Diffs a turn has seen on a tool call, by call id (Codex puts the diff on the first `tool_call`; the completed update carries none). Kept per `open` set. */
const seenDiffs = new WeakMap<Set<string>, Map<string, Diff[]>>();
function rememberDiffs(open: Set<string>, id: string, update: Record<string, any>): void {
  const found = diffsOf(update); if (!found.length) return;
  let m = seenDiffs.get(open); if (!m) { m = new Map(); seenDiffs.set(open, m); }
  m.set(id, found);
}
/** The diffs of a call that completed: its own, else the ones seen earlier. Does not forget them; the tool end does. */
export function completedDiffs(open: Set<string>, update: Record<string, any>): Diff[] {
  const own = diffsOf(update);
  return own.length ? own : seenDiffs.get(open)?.get(String(update.toolCallId ?? "")) ?? [];
}
/** The title a call started with and the latest one it was given (Claude Code names a call on a later update; spec tool_end.title carries the final name). Per `open` set. */
const titles = new WeakMap<Set<string>, Map<string, { start: string; latest: string }>>();
function noteTitle(open: Set<string>, id: string, title: unknown, starting = false): void {
  if (typeof title !== "string" || !title.trim()) return;
  let m = titles.get(open); if (!m) { m = new Map(); titles.set(open, m); }
  const cur = m.get(id);
  m.set(id, { start: starting ? title : cur?.start ?? "", latest: title });
}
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
        const started: CodingStreamEvent = { kind: "helper_start", detail: { helper_id: id.slice(0, 200), name: String(update.title ?? meta.toolName).slice(0, 200), ...(task ? { task: task.slice(0, 2000) } : {}) } };
        if (update.status === "completed" || update.status === "failed") { if (update._meta?.claudeCode?.toolResponse?.isAsync === true) { open.add(`async:${id}`); return [started]; } open.delete(`helper:${id}`); return [started, { kind: "helper_end", detail: { helper_id: id.slice(0, 200), status: update.status === "failed" ? "failed" : "done" } }]; }
        return [started];
      }
      const parent = typeof meta.parentToolUseId === "string" && open.has(`helper:${meta.parentToolUseId}`) ? meta.parentToolUseId : null;
      open.add(id); rememberDiffs(open, id, update); noteTitle(open, id, update.title, true);
      const start: CodingStreamEvent = { kind: "tool_start", detail: { tool_call_id: id.slice(0, 200), name: String(update.kind ?? update.title ?? "tool").slice(0, 200), ...(update.title ? { title: String(update.title).slice(0, 300) } : {}), ...(update.rawInput && typeof update.rawInput === "object" && !Array.isArray(update.rawInput) ? { input: update.rawInput } : {}), ...(parent ? { helper_id: parent.slice(0, 200) } : {}) } };
      return update.status === "completed" || update.status === "failed" ? [start, toolEnd(update, id, open)] : [start];
    }
    case "tool_call_update": {
      const id = String(update.toolCallId ?? ""); if (!id) return [];
      if (open.has(id)) noteTitle(open, id, update.title);
      if (update._meta?.claudeCode?.toolResponse?.isAsync === true && open.has(`helper:${id}`)) open.add(`async:${id}`);
      if (update.status !== "completed" && update.status !== "failed") { if (open.has(id)) rememberDiffs(open, id, update); return []; }
      if (open.has(`helper:${id}`)) {
        // An async helper (Claude Code's Agent tool) answers at once with a launch note; its real end is when the turn's prompt answers.
        if (update._meta?.claudeCode?.toolResponse?.isAsync === true) open.add(`async:${id}`);
        if (open.has(`async:${id}`)) return [];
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
/** Ends every helper still open when the prompt answers (done) or the turn fails or is cancelled (failed). */
export function closeOpenHelpers(open: Set<string>, status: "done" | "failed"): CodingStreamEvent[] {
  const out: CodingStreamEvent[] = [];
  for (const key of [...open]) if (key.startsWith("helper:")) { open.delete(key); open.delete(`async:${key.slice(7)}`); out.push({ kind: "helper_end", detail: { helper_id: key.slice(7), status } }); }
  return out;
}
/** Ends every tool step still open when a turn fails or is cancelled, so no card is left running. */
export function closeOpenTools(open: Set<string>, status: "error" | "cancelled" = "error"): CodingStreamEvent[] {
  const out: CodingStreamEvent[] = [];
  for (const key of [...open]) if (!key.startsWith("helper:") && !key.startsWith("async:")) { open.delete(key); out.push({ kind: "tool_end", detail: { tool_call_id: key.slice(0, 200), status } }); }
  return out;
}
function toolEnd(update: Record<string, any>, id: string, open: Set<string>): CodingStreamEvent {
  open.delete(id);
  const diffs = update.status === "failed" ? [] : completedDiffs(open, update);
  const named = titles.get(open)?.get(id); titles.get(open)?.delete(id);
  const finalTitle = named && named.latest && named.latest !== named.start ? named.latest.slice(0, 300) : null;
  seenDiffs.get(open)?.delete(id);
  const output = (Array.isArray(update.content) ? update.content : []).map((c: any) => c?.content?.type === "text" ? String(c.content.text ?? "") : "").filter(Boolean).join("\n");
  const changed = diffs.map((d) => `edited ${d.path} (+${d.added} -${d.removed})`).join("\n");
  const shown = [changed, output].filter(Boolean).join("\n");
  return { kind: "tool_end", detail: { tool_call_id: id.slice(0, 200), status: update.status === "failed" ? "error" : "ok", ...(finalTitle ? { title: finalTitle } : {}), ...(shown ? { output: redactCredentials(shown).text.slice(-4000) } : {}) } };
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

/** The weekly (and other) meters of a `quota/status_update` notification: window id, percent and reset time only. Pool labels, states and everything else are dropped. */
export function limitsOfQuotaStatus(params: Record<string, any> | undefined): { window: string; used_percent: number; resets_at?: string }[] {
  const out: { window: string; used_percent: number; resets_at?: string }[] = [];
  for (const pool of Array.isArray(params?.pools) ? params!.pools : []) {
    for (const m of Array.isArray(pool?.meters) ? pool.meters : []) {
      const id = typeof m?.meterId === "string" ? m.meterId : ""; const pct = Number(m?.usedPercent);
      if (!id || !Number.isFinite(pct)) continue;
      const at = typeof m?.resetsAt === "string" && !Number.isNaN(Date.parse(m.resetsAt)) ? new Date(m.resetsAt).toISOString() : null;
      if (!out.some((o) => o.window === id.slice(0, 40))) out.push({ window: id.slice(0, 40), used_percent: Math.min(100, Math.max(0, Math.round(pct * 10) / 10)), ...(at ? { resets_at: at } : {}) });
    }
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
  // The program asks to leave its own plan mode and start the work (Claude Code's ExitPlanMode). Home's brake never answers this one by level (lib/codingBridge.ts).
  if (kind === "switch_mode") return { effect: "command", detail: { command: "Approve the plan and leave plan mode" }, plan_approval: true };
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

/** An MCP server entry for `session/new` (stdio form). */
export interface AcpMcpServer { name: string; command: string; args: string[]; env: { name: string; value: string }[] }
/** Home's MCP tool is offered to Claude Code and Codex only: Pi (local, claude-api) has no MCP passthrough, so it gets none whatever the callback returns. */
export function mcpServersFor(worker: string, make: ((ctx: { personId: string; sessionId: string }) => AcpMcpServer[]) | undefined, ctx: { personId: string; sessionId: string }): AcpMcpServer[] {
  return (MCP_PASSTHROUGH_WORKERS as readonly string[]).includes(worker) && make ? make(ctx) : [];
}

/** What a `diff` content block changed: lines added and removed (a plain line count, never the text). */
export function diffsOf(update: Record<string, any>): { path: string; added: number; removed: number }[] {
  const out: { path: string; added: number; removed: number }[] = [];
  for (const c of Array.isArray(update.content) ? update.content : []) {
    if (c?.type !== "diff" || typeof c.path !== "string") continue;
    const before = typeof c.oldText === "string" && c.oldText ? c.oldText.split("\n").filter((l: string, i: number, a: string[]) => !(i === a.length - 1 && l === "")) : [];
    const after = typeof c.newText === "string" ? c.newText.split("\n").filter((l: string, i: number, a: string[]) => !(i === a.length - 1 && l === "")) : [];
    const keep = new Set(before); const keepAfter = new Set(after);
    out.push({ path: c.path, added: after.filter((l: string) => !keep.has(l)).length, removed: before.filter((l: string) => !keepAfter.has(l)).length });
  }
  return out;
}

/** Models and effort settings from a `session/new` or `session/load` result. */
export function choicesOfResult(result: any): { models: { id: string; name: string }[]; efforts: { id: string; values: string[] }[] } {
  const models = (Array.isArray(result?.models?.availableModels) ? result.models.availableModels : []).map((m: any) => ({ id: String(m.modelId ?? m.id ?? ""), name: String(m.name ?? m.modelId ?? m.id ?? "") })).filter((m: { id: string }) => m.id);
  const efforts = (Array.isArray(result?.configOptions) ? result.configOptions : []).filter((o: any) => /effort|reasoning|thought/i.test(String(o?.id ?? ""))).map((o: any) => ({ id: String(o.id), values: (Array.isArray(o.options) ? o.options : []).map((v: any) => String(v?.value ?? v?.id ?? v)).filter(Boolean) }));
  return { models, efforts };
}

/** An adapter failure as the person should read it. The adapter's own text is only inspected, never shown or stored. */
export function acpFailureOf(error: unknown, stderrTail = ""): CodingTurnError {
  const text = `${error instanceof Error ? error.message : String(error)} ${stderrTail}`;
  if (error instanceof AcpError && error.code === -32000) return new CodingTurnError("outside_login");
  if (/usage limit|rate.?limit|quota|\b429\b|too many requests|exceeded your/i.test(text)) return new CodingTurnError("outside_quota");
  if (/unsupported (protocol )?version|protocol ?version|incompatible|version mismatch|unknown method|method not found/i.test(text)) return new CodingTurnError("outside_version");
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|fetch failed|offline|getaddrinfo/i.test(text)) return new CodingTurnError("outside_network");
  if (/authentication required|not (logged|signed) in|please (run )?\/?(login|sign in)|invalid[_ ]grant|(refresh |access )?token (has )?(expired|was revoked|revoked)|session expired|\b401\b|unauthorized/i.test(error instanceof Error ? error.message : String(error))) return new CodingTurnError("outside_login");
  return new CodingTurnError("agent_exit");
}

/** Per-worker hooks: what one adapter needs beyond the shared flow (the Codex, Claude and local sessions plug in here). */
export interface AcpTurnContext { personId: string; sessionId: string; worker: AcpWorker; host: CodingHost }
export interface AcpWorkerHooks {
  onSessionReady?(client: AcpClient, acpId: string, ctx: AcpTurnContext): Promise<void> | void;
  afterPrompt?(client: AcpClient, response: any, ctx: AcpTurnContext): Promise<void> | void;
  mapError?(error: unknown, stderrTail: string): CodingTurnError | null;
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
  /** P2-GAPB: the file, folder and network fence the adapter runs inside. The real adapter never starts without it; a test that passes its own `launch` may leave it out. */
  fence?: CodingFence;
  /** The folder the agent works in for a session. */
  workspaceOf(input: { personId: string; sessionId: string }): string;
  /** Who owns a session; null when it is gone. */
  personOf(sessionId: string): string | null;
  /** The one adult check for an outside credential (track 6: mayHaveExternalCredential). A child or a teen never reaches an outside agent. */
  mayUseOutside(personId: string): boolean;
  store?: AcpSessionStore;
  env?: NodeJS.ProcessEnv;
  /** Extra variables for one person's adapter, merged last over their config home (for example a worker's own home choice). Never the operator's. */
  envFor?(personId: string): Record<string, string>;
  /** Seconds of silence (no update, no open ask) after which a turn is cancelled as a lost network. Default 90 s. */
  quietMs?: number;
  /** The longer quiet limit while a tool call is running (a silent test run or build). Default 30 min. */
  quietToolMs?: number;
  /** Called when a turn fails because the person's sign-in ran out (drop the cached login state). */
  onLoginLost?(personId: string): void;
  /** Limit windows the agent reported during a turn, as soon as they are read, so a turn the limit stopped still records them. */
  onLimits?(personId: string, limits: ReturnType<typeof limitsOfUpdate>): void;
  hooks?: AcpWorkerHooks;
  /** The person's model and effort choice for a session, read at every turn so a change mid-session applies from the next message. */
  choices?(ctx: { personId: string; sessionId: string }): { model?: string; effort?: string };
  /** Home's MCP server entries for `session/new`; used only for the workers that can pass MCP through. */
  mcpServers?(ctx: { personId: string; sessionId: string }): AcpMcpServer[];
  /** Home's own tool for this worker, on one owner-only socket per turn (CODE-HOMETOOL-ACP-01, lib/codingHomeToolSocket.ts). Null when it cannot be offered for this turn. */
  homeTool?(ctx: { personId: string; sessionId: string; host: CodingHost; live(): boolean }): Promise<HomeToolTurn | null>;
}

/** What an adapter program may see: no hub secrets and never the operator's own login. Only what a command line tool needs to run; its HOME, XDG_*, CODEX_HOME and CLAUDE_CONFIG_DIR come from the person's own config home (`person`), and every provider variable of the hub's environment is dropped. */
const ENV_KEEP = ["PATH", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "TERM", "SSL_CERT_FILE", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];
export function adapterEnv(source: NodeJS.ProcessEnv = process.env, person: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ENV_KEEP) if (typeof source[key] === "string") out[key] = source[key]!;
  return { ...out, ...person };
}

export function createAcpAgent(deps: AcpAgentDeps): CodingAgent {
  const adapter = ACP_ADAPTERS[deps.worker];
  const launch = deps.launch ?? (() => acpLaunchFor(deps.worker));
  const store = deps.store ?? trailSessionStore;
  return {
    ready: (sessionId) => {
      const person = sessionId ? deps.personOf(sessionId) : null;
      if (person && !deps.mayUseOutside(person)) return "Only adults can use this coding agent. Ask an adult in your home to start the session.";
      if (!deps.launch && !acpInstalled(deps.worker)) return CODING_COMPONENT_MISSING_LINE;
      if (!deps.launch && !deps.fence) return FENCE_UNAVAILABLE_LINE;
      const fenceLine = deps.fence?.unavailable(); if (fenceLine) return fenceLine;
      return null;
    },
    async runTurn(input): Promise<CodingTurnResult> {
      const personId = deps.personOf(input.sessionId); if (!personId) throw new Error("session_missing");
      if (!deps.mayUseOutside(personId)) throw new CodingTurnError("no_access");
      if (!deps.launch && !deps.fence) throw new CodingTurnError("no_access");
      const fenceLine = deps.fence?.unavailable(); if (fenceLine) throw new CodingTurnError("no_access");
      const cwd = deps.workspaceOf({ personId, sessionId: input.sessionId });
      // Home's tool is declared only where it can work: outside a fence, or inside one that can name a single socket (macOS). Otherwise nothing is declared at all.
      let ended = false;
      const tool = deps.homeTool && (MCP_PASSTHROUGH_WORKERS as readonly string[]).includes(deps.worker) && (!deps.fence || deps.fence.allowsOneSocket?.() === true)
        ? await deps.homeTool({ personId, sessionId: input.sessionId, host: input.host, live: () => !ended && !input.signal.aborted }).catch(() => null) : null;
      let fenced: ReturnType<CodingFence["wrap"]> | null = null;
      try { fenced = deps.fence ? deps.fence.wrap(launch(), { worker: deps.worker, personId, cwd, ...(tool ? { unixSockets: [tool.path] } : {}) }) : null; }
      catch (e) { await tool?.close(); throw e; }
      const open = new Set<string>();
      const host: CodingHost = input.host;
      const known = new Map<string, Record<string, any>>(); let pendingAsks = 0;
      // The lost-network watch (G3) on the shared watchdog: silence for `quietMs` (90 s) cancels the turn as outside_network; while a tool call is open (a silent build or test run) the longer `quietToolMs` applies; an open ask pauses it.
      const toolRunning = (): boolean => [...open].some((k) => !k.startsWith("helper:") && !k.startsWith("async:"));
      let net: ReturnType<typeof quietWatch> | undefined; let toolWas = false;
      const sign = (): void => { net?.touch(); const now = toolRunning(); if (now !== toolWas) { toolWas = now; net?.recheck(); } };
      const wrote = new Set<string>(); let asks = 0; let acpId = ""; let live = false; let limits: ReturnType<typeof limitsOfUpdate> = [];
      const client = new AcpClient(fenced?.launch ?? launch(), {
        cwd, env: adapterEnv(deps.env ?? process.env, { ...personAgentEnv(personId), ...(deps.envFor?.(personId) ?? {}) }),
        handlers: {
          // Only the quota notification is read (limits for the meter). `auth/status_update` carries the person's account email: it is never read, stored or shown.
          onNotification: (method, params) => { if (live && method === "quota/status_update") { const found = limitsOfQuotaStatus(params as Record<string, any>); if (found.length) { limits = found; deps.onLimits?.(personId, found); } } },
          onUpdate: (u) => {
            host.alive?.(); // any update is a sign of life for the quiet-turn watchdog, mapped or not
            // The adapter lists its own slash commands right after the session starts, before `live`: kept in memory for the composer only (never stored or logged).
            if ((u as Record<string, any>).sessionUpdate === "available_commands_update") recordNativeCommands(input.sessionId, u as Record<string, any>);
            if (!live) return;
            sign();
            const up = u as Record<string, any>;
            background.note(up);
            if ((up.sessionUpdate === "tool_call" || up.sessionUpdate === "tool_call_update") && up.toolCallId) {
              // Titles, kinds and inputs arrive on earlier or later updates of the same call: keep the latest of each by call id.
              const prev = known.get(String(up.toolCallId)) ?? {};
              const next = { ...prev }; for (const k of ["title", "kind", "rawInput", "locations"]) if (up[k] !== undefined && up[k] !== null && !(Array.isArray(up[k]) && up[k].length === 0)) next[k] = up[k];
              known.set(String(up.toolCallId), next);
            }
            if (up.sessionUpdate === "usage_update") { const found = limitsOfUpdate(up); if (found.length) { limits = found; deps.onLimits?.(personId, found); } if (Number.isFinite(up.used) && Number.isFinite(up.size) && up.size > 0) recordContextMeter(input.sessionId, { used: up.used, size: up.size }); }
            // A file is recorded as written only when its tool call completed, never while the ask is still open or after a deny.
            if ((up.sessionUpdate === "tool_call_update" || up.sessionUpdate === "tool_call") && up.status === "completed") for (const d of completedDiffs(open, up)) { wrote.add(d.path); host.emit({ kind: "file_write", path: d.path }); }
            for (const e of mapAcpUpdate(u as Record<string, any>, open)) host.stream?.(e); sign(); },
          onPermission: async (rawAsk) => {
            pendingAsks++; sign();
            const seen = rawAsk.toolCall?.toolCallId ? known.get(String(rawAsk.toolCall.toolCallId)) : undefined;
            const ask = seen ? { ...rawAsk, toolCall: { ...seen, ...Object.fromEntries(Object.entries(rawAsk.toolCall ?? {}).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0))) } } as typeof rawAsk : rawAsk;
            try {
            // The program's own ask for Home's tool: shown as a helper start (never as a shell command), and a yes covers exactly that one call.
            const helper = tool !== null && isHomeToolAsk(ask);
            // An outside helper is asked about by the call itself, on its own card: the program's ask for it is let through, not doubled.
            if (helper && typeof ask.toolCall?.rawInput?.worker === "string" && ask.toolCall.rawInput.worker !== "local") return optionFor(ask.options, true);
            const request = helper ? helperStartRequest(typeof ask.toolCall?.rawInput?.brief === "string" ? ask.toolCall.rawInput.brief : "") : permissionRequestOf(ask); const id = `${input.turnId}-${++asks}`;
            // The ask-layer fence (second layer behind the operating system fence): a path outside the session's folder is refused whatever the level, and the program is told no.
            if (deps.fence && !helper && fenceRefusalOf({ personId, workspace: cwd }, request)) return optionFor(ask.options, false);
            const askEvent: CodingStreamEvent = { kind: "approval_ask", detail: { request_id: id, ...(ask.toolCall?.toolCallId ? { tool_call_id: String(ask.toolCall.toolCallId).slice(0, 200) } : {}), what: String(request.detail?.command ?? request.detail?.path ?? request.detail?.host ?? request.effect).slice(0, 1000) || request.effect, options: (request.effect === "command" || request.effect === "file_write") && !request.plan_approval && !request.helper_start ? [{ id: "allow", label: "Allow once" }, { id: "allow_session", label: "Allow for this session" }, { id: "reject", label: "Deny" }] : [{ id: "allow", label: "Allow once" }, { id: "reject", label: "Deny" }] } };
            // The ask goes through Home's own brake and card. "For this session" is Home's own allowance (the bridge auto-allows the same command or path again); the adapter's `allow_always` is never sent back.
            const answerP = host.permit(request);
            // The ask is shown only when the brake holds for the person: an allowance or a plain yes answers at once and shows no card.
            const held = await Promise.race([answerP.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 0))]);
            if (held) host.stream?.(askEvent);
            const answer = await answerP;
            if (helper && answer === "allow") tool?.credit();
            return optionFor(ask.options, answer === "allow");
            } finally { pendingAsks--; sign(); }
          },
        },
      });
      const stop = (): void => { if (acpId) client.notify("session/cancel", { sessionId: acpId }); else void client.close(); };
      input.signal.addEventListener("abort", stop, { once: true });
      const background = openBackground(input.sessionId, async (taskId) => (await client.request<{ stopped?: boolean }>("_session/async_task/stop", { sessionId: acpId, asyncTaskId: taskId }, 20_000)).stopped === true);
      // A stop is a request: an adapter that does not answer session/cancel within the grace is closed (its process killed), so the turn ends stopped and the slot is freed.
      const releaseClose = closeAfterAbort(input.signal, () => client.close());
      try {
        const init = await client.initialize(deps.worker === "claude-code");
        const gotVersion = (init as any).agentInfo?.version;
        if (typeof gotVersion === "string" && gotVersion !== adapter.version) throw new CodingTurnError("outside_version");
        const prior = store.get(personId, input.sessionId);
        let loaded = false;
        // A load replays the old conversation as updates: they are ignored (`live` is still false), and a session the adapter no longer has starts a new one.
        const mcpServers = [...mcpServersFor(deps.worker, deps.mcpServers, { personId, sessionId: input.sessionId }), ...(tool ? [tool.server] : [])];
        let result: any = null;
        if (prior && init.agentCapabilities?.loadSession) { try { result = await client.request("session/load", { sessionId: prior, cwd, mcpServers }, 120_000); acpId = prior; loaded = true; } catch { /* fall through to a new session */ } }
        if (!loaded) { result = await client.request<{ sessionId: string }>("session/new", { cwd, mcpServers }, 120_000); acpId = result.sessionId; store.set(personId, input.sessionId, acpId); }
        const offered = choicesOfResult(result);
        if (offered.models.length || offered.efforts.length) recordAcpChoices(input.sessionId, offered);
        // The person's model and effort, applied at the start of every turn when they differ from what this adapter session already has.
        const want = deps.choices?.({ personId, sessionId: input.sessionId }) ?? {};
        // Each turn starts a fresh adapter process, so the choice is sent every turn; a change mid-session applies from the next message.
        {
          if (want.model && (offered.models.length || acpChoicesOf(input.sessionId)?.models.length)) { try { await client.request("session/set_model", { sessionId: acpId, modelId: want.model }, 20_000); } catch { /* an adapter without model choice keeps its own */ } }
          const effortOption = offered.efforts[0]?.id ?? "reasoning_effort";
          if (want.effort) { assertConfigAllowed(deps.worker, effortOption, want.effort); try { await client.request("session/set_config_option", { sessionId: acpId, configId: effortOption, value: want.effort }, 20_000); } catch { /* same */ } }
        }
        // Claude Code asks for permission only in its default mode; the auto mode would run commands with no ask.
        if (deps.worker === "claude-code") { assertModeAllowed(deps.worker, "default"); try { await client.request("session/set_mode", { sessionId: acpId, modeId: "default" }, 20_000); } catch { /* an adapter without modes already asks */ } }
        await deps.hooks?.onSessionReady?.(client, acpId, { personId, sessionId: input.sessionId, worker: deps.worker, host });
        live = true;
        open.clear();
        if (input.signal.aborted) return {};
        // A turn that goes quiet (no update, no open ask) for too long is a lost network: the program retries silently, so cancel and say so.
        const quietMs = deps.quietMs ?? 90_000; const quietToolMs = deps.quietToolMs ?? 30 * 60_000;
        const lost = new Promise<never>((_, reject) => { net = quietWatch({ quietMs: () => (toolRunning() ? quietToolMs : quietMs), paused: () => pendingAsks > 0, onQuiet: () => { stop(); reject(new CodingTurnError("outside_network")); } }); });
        lost.catch(() => undefined);
        const response = await Promise.race([client.request("session/prompt", { sessionId: acpId, prompt: [{ type: "text", text: input.message }, ...(await attachmentBlocks(cwd, input.attachments))] }), lost]);
        net?.stop();
        for (const e of closeOpenHelpers(open, "done")) host.stream?.(e);
        await deps.hooks?.afterPrompt?.(client, response, { personId, sessionId: input.sessionId, worker: deps.worker, host });
        const usage = usageOfResponse(response);
        // Limits alone still reach the meter when the response carried no token usage.
        if (usage || limits.length) host.stream?.({ kind: "usage", detail: { ...(usage ?? { input_tokens: 0, output_tokens: 0 }), ...(limits.length ? { limits } : {}) } });
        if (response?.stopReason === "refusal") throw new CodingTurnError("model_refused");
        return usage ? { usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens } } : {};
      } catch (error) {
        net?.stop();
        for (const e of [...closeOpenTools(open, input.signal.aborted ? "cancelled" : "error"), ...closeOpenHelpers(open, "failed")]) host.stream?.(e);
        if (input.signal.aborted) return {};
        if (error instanceof CodingTurnError) throw error;
        const mapped = deps.hooks?.mapError?.(error, client.stderrTail) ?? acpFailureOf(error, client.stderrTail);
        // A sign-in that ran out: the cached "connected" is stale, so the next check reads the person's own folder again.
        if (mapped.reason === "outside_login") deps.onLoginLost?.(personId);
        appendLogLine(`coding acp_failed worker=${deps.worker} session=${input.sessionId} reason=${mapped.reason}`);
        throw mapped;
      } finally {
        input.signal.removeEventListener("abort", stop);
        releaseClose();
        background.close();
        ended = true;
        await client.close();
        await tool?.close();
        fenced?.dispose();
      }
    },
  };
}
