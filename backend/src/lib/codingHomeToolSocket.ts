// CODE-HOMETOOL-ACP-01: how an outside agent (Claude Code, Codex) reaches Home's one tool, `start_helper`, from inside the fence.
// A local helper is decided here (Home's own ask, by the level). An outside helper goes to the turn host, which holds it for the person's card, as for the local coder.
// Home opens one unix socket per turn in a folder only Home's user can enter; the fence names that single path; the program's stdio tool server is the
// system's own `nc -U <socket>`, which only copies lines. Home opens no TCP port, route or token for this, and nothing new leaves the home.
// The adapters' own way (a tool server over ACP) is not used: inside the fence it needs a 127.0.0.1 listener, which the fence refuses.
// Every call is checked again here: the person, the session, the turn still running, a cap per turn, and Home's own ask answered yes.
// Rule 6a: what is recorded is a typed outcome and a duration. No brief, title, session, person, path or hash.
import { chmodSync, existsSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { makeDir } from "@/lib/classFolders";
import { createServer, type Socket } from "node:net";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { HELPER_BRIEF_MAX, isOutsideWorker, parseStartHelperArgs } from "@/lib/codingChildren";
import { CodingSessionError } from "@/lib/codingSessions";
import { HOME_MCP_SERVER, handleHomeMcpRequest, type JsonRpcRequest, type JsonRpcResponse } from "@/lib/codingHomeMcp";
import type { AcpMcpServer } from "@/lib/codingAcp";
import type { CodingHost, PermissionAnswer, PermissionRequest } from "@/lib/codingBridge";
import type { PersonRow } from "@/types";

/** The program that copies the agent's stdio to the socket: part of macOS, so Home ships no script for it. */
export const HOME_TOOL_BRIDGE = "/usr/bin/nc";
export const HOME_TOOL_NAME = "start_helper";
export const HOME_TOOL_CALLS_PER_TURN = 3;
export const HOME_TOOL_BRIEF_MAX = HELPER_BRIEF_MAX;
/** A unix socket path is at most 104 bytes on macOS, the ending zero included. */
const SOCKET_PATH_MAX = 103;
const LINE_MAX = 1024 * 1024;

export type HomeToolOutcome = "started" | "refused" | "denied" | "over_cap" | "too_long" | "not_live" | "second_connection" | "path_too_long" | "bridge_missing";
const counts: Record<HomeToolOutcome, number> = { started: 0, refused: 0, denied: 0, over_cap: 0, too_long: 0, not_live: 0, second_connection: 0, path_too_long: 0, bridge_missing: 0 };
function record(outcome: HomeToolOutcome, startedAt?: number): void {
  counts[outcome] += 1;
  console.log(`[coding] home_tool outcome=${outcome}${startedAt === undefined ? "" : ` duration_ms=${Math.max(0, Math.round(Date.now() - startedAt))}`}`);
}
/** Counts by outcome, tied to nobody. */
export function homeToolCounters(): Readonly<Record<HomeToolOutcome, number>> { return { ...counts }; }

let rootOverride: string | null = null;
let bridgeOverride: string | null = null;
/** Tests only. */
export function __setHomeToolSocketRootForTests(dir: string | null): void { rootOverride = dir; }
/** Tests only. */
export function __setHomeToolBridgeForTests(path: string | null): void { bridgeOverride = path; }
/** Tests only. */
export function __resetHomeToolCountersForTests(): void { for (const k of Object.keys(counts) as HomeToolOutcome[]) counts[k] = 0; }
export const homeToolSocketRoot = (): string => rootOverride ?? join(dataDir, "coding-sock");

/** Removes sockets a crash or a restart left behind. Called once when Home starts. */
export function sweepHomeToolSockets(root: string = homeToolSocketRoot()): number {
  if (!existsSync(root)) return 0;
  let removed = 0;
  for (const name of readdirSync(root)) { try { rmSync(join(root, name), { recursive: true, force: true }); removed += 1; } catch { /* the next start tries again */ } }
  return removed;
}

export interface HomeToolSocket { path: string; server: AcpMcpServer; close(): Promise<void> }

/**
 * One socket for one turn. Folder 0700, socket 0600, a random name, one accepted connection for the life of the socket (a second is dropped unanswered).
 * Null when it cannot be made safely (the path would be too long, or the bridge program is missing): the tool is then simply not offered for that turn.
 */
export async function openHomeToolSocket(opts: { root: string; serve(request: JsonRpcRequest): Promise<JsonRpcResponse | null> }): Promise<HomeToolSocket | null> {
  const bridge = bridgeOverride ?? HOME_TOOL_BRIDGE;
  if (!existsSync(bridge)) { record("bridge_missing"); return null; }
  makeDir(opts.root, { recursive: true, mode: 0o700 }); chmodSync(opts.root, 0o700);
  const dir = join(realpathSync(opts.root), randomBytes(6).toString("hex"));
  const path = join(dir, "h.sock");
  if (Buffer.byteLength(path) > SOCKET_PATH_MAX) { record("path_too_long"); return null; }
  makeDir(dir, { mode: 0o700 }); chmodSync(dir, 0o700);
  let taken = false; let conn: Socket | null = null; let closed = false;
  const server = createServer((c) => {
    if (taken || closed) { record("second_connection"); c.destroy(); return; }
    taken = true; conn = c;
    let buffer = ""; let chain: Promise<void> = Promise.resolve();
    c.on("error", () => undefined);
    c.on("data", (chunk) => {
      buffer += String(chunk);
      if (buffer.length > LINE_MAX) { c.destroy(); return; }
      let at: number;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1);
        if (!line) continue;
        let request: JsonRpcRequest;
        try { const parsed = JSON.parse(line) as JsonRpcRequest; if (!parsed || typeof parsed.method !== "string") continue; request = parsed; } catch { continue; }
        // One at a time, in the order sent, so two calls in one turn cannot race past the cap or the ask.
        chain = chain.then(async () => {
          const reply = await opts.serve(request).catch((): JsonRpcResponse => ({ jsonrpc: "2.0", id: request.id ?? null, error: { code: -32603, message: "Home could not answer that just now." } }));
          if (reply && !closed && !c.destroyed) c.write(`${JSON.stringify(reply)}\n`);
        });
      }
    });
  });
  server.on("error", () => undefined);
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, () => resolve()); });
    chmodSync(path, 0o600);
  } catch {
    try { server.close(); } catch { /* never listened */ }
    rmSync(dir, { recursive: true, force: true });
    return null;
  }
  return {
    path,
    server: { name: HOME_MCP_SERVER, command: bridge, args: ["-U", path], env: [] },
    async close() {
      if (closed) return;
      closed = true;
      conn?.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** What Home's brake and card see for one helper start: a command by effect, decided by the level, never by a "for this session" allowance. */
export function helperStartRequest(brief: string): PermissionRequest {
  const first = brief.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return { effect: "command", detail: { command: `Start a local helper: ${first.slice(0, 200)}`.trim() }, helper_start: true };
}

/** Whether a program's own permission ask is for Home's tool (both programs title it "<server>: <tool>"; Claude Code also names it mcp__home__...). */
export function isHomeToolAsk(ask: { toolCall?: { title?: string | null; rawInput?: Record<string, unknown> | null } | null }): boolean {
  const title = String(ask.toolCall?.title ?? "").trim();
  return new RegExp(`^(${HOME_MCP_SERVER}: ?${HOME_TOOL_NAME}|mcp__${HOME_MCP_SERVER}__${HOME_TOOL_NAME})$`, "i").test(title);
}

export interface HomeToolTurn { path: string; server: AcpMcpServer; /** The person (or the level) said yes to the program's own ask for the tool: the next call needs no second ask. */ credit(): void; close(): Promise<void> }
export interface HomeToolTurnInput { root: string; person(): PersonRow | null; sessionId: string; permit(request: PermissionRequest): Promise<PermissionAnswer>; live(): boolean; /** The turn host's `start_helper`: the only way an outside helper starts. */ helper?: CodingHost["helper"] }

const toolSays = (id: string | number | null, text: string, isError: boolean): JsonRpcResponse => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError } });

/** The socket plus the checks made at every call. A refusal is a tool result the agent can read, never a raw error. */
export async function openHomeToolTurn(o: HomeToolTurnInput): Promise<HomeToolTurn | null> {
  let calls = 0; let credits = 0;
  const ended = new AbortController(); // closing the socket takes a held helper card with it: nobody is left to hear the answer
  const serve = async (request: JsonRpcRequest): Promise<JsonRpcResponse | null> => {
    if (request.method.startsWith("notifications/") || (request.id === undefined && request.method !== "ping")) return null;
    const id = request.id ?? null;
    const who = o.person();
    if (!who || !o.live()) {
      if (request.method === "tools/call") { record("not_live"); return toolSays(id, "This turn is over, so Home did not start a helper.", true); }
      return { jsonrpc: "2.0", id, error: { code: -32001, message: "That session was not found. It may have been deleted." } };
    }
    if (request.method !== "tools/call") return handleHomeMcpRequest(who, o.sessionId, request);
    const startedAt = Date.now();
    const name = typeof request.params?.name === "string" ? request.params.name : "";
    // Anything but the one tool is refused by the handler itself, with no ask shown for it.
    if (name !== HOME_TOOL_NAME) { record("refused", startedAt); return handleHomeMcpRequest(who, o.sessionId, request); }
    calls += 1;
    if (calls > HOME_TOOL_CALLS_PER_TURN) { record("over_cap", startedAt); return toolSays(id, `Home starts at most ${HOME_TOOL_CALLS_PER_TURN} helpers in one turn. Wait for these to finish, or ask the person to start another from the session.`, true); }
    const args = (request.params?.arguments ?? {}) as Record<string, unknown>;
    const brief = typeof args.brief === "string" ? args.brief : "";
    if (brief.length > HOME_TOOL_BRIEF_MAX) { record("too_long", startedAt); return toolSays(id, `That brief is too long for a helper. Keep it under ${HOME_TOOL_BRIEF_MAX.toLocaleString("en-US")} characters and try again.`, true); }
    // An outside helper is the person's press and nothing else: no level, no credit from the program's own ask, no "Home tool" yes answers it.
    if (typeof args.worker === "string" && isOutsideWorker(args.worker)) {
      if (credits > 0) credits -= 1; // a yes the person gave for a local helper is not kept for a later call
      let parsed: ReturnType<typeof parseStartHelperArgs>;
      try { parsed = parseStartHelperArgs(args); } catch (e) { record("refused", startedAt); return toolSays(id, e instanceof CodingSessionError ? e.message : "Home could not start the helper just now.", true); }
      const made = await o.helper?.({ ...parsed, signal: ended.signal });
      if (!made) { record("denied", startedAt); return toolSays(id, "Home did not start the helper: the person, or the session's level, said no.", true); }
      if ("refused" in made) { record("refused", startedAt); return toolSays(id, made.refused, true); }
      record("started", startedAt);
      return toolSays(id, `Started a helper in its own session (${made.child_session_id}). It works on its own; its answer comes back to you as a note in a later turn.`, false);
    }
    if (credits > 0) credits -= 1;
    else if ((await o.permit(helperStartRequest(brief))) !== "allow") { record("denied", startedAt); return toolSays(id, "Home did not start the helper: the person, or the session's level, said no.", true); }
    if (!o.live()) { record("not_live", startedAt); return toolSays(id, "This turn is over, so Home did not start a helper.", true); }
    const reply = await handleHomeMcpRequest(who, o.sessionId, request);
    record((reply?.result as { isError?: boolean } | undefined)?.isError ? "refused" : "started", startedAt);
    return reply;
  };
  const socket = await openHomeToolSocket({ root: o.root, serve });
  if (!socket) return null;
  return { path: socket.path, server: socket.server, credit: () => { credits += 1; }, close: () => { ended.abort(); return socket.close(); } };
}

/** What the ACP agent is given for a worker that is offered the tool: one checked socket per turn, for the person who owns the turn. */
export function homeToolForTurns(): (ctx: { personId: string; sessionId: string; host: CodingHost; live(): boolean }) => Promise<HomeToolTurn | null> {
  return (ctx) => openHomeToolTurn({
    root: homeToolSocketRoot(), sessionId: ctx.sessionId, live: ctx.live,
    person: () => (db.select().from(people).where(eq(people.id, ctx.personId)).get() as PersonRow | undefined) ?? null,
    permit: (request) => ctx.host.permit(request),
    ...(ctx.host.helper ? { helper: (request) => ctx.host.helper!(request) } : {}),
  });
}
