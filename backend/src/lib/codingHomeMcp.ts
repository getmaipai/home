// P2-T8: the routing hook between an outside agent's MCP client and Home's tools. The ACP client (lib/codingAcp*.ts, track T3B) hands every MCP request that
// reaches the Home server (MCP over ACP, or a stdio shim that forwards the JSON) to `handleHomeMcpRequest` and writes the returned JSON-RPC result back; it passes
// `homeMcpOffered(worker)` to decide whether `session/new` names the Home server. Both are no-ops for Pi (the local coder and the Claude API worker), which has no MCP, so nothing is ever offered to it.
// No new credential or route: the caller already runs inside the session's own turn, so `person` and `sessionId` come from the turn, never from the agent's message.
import { CodingSessionError, getSessionRow } from "@/lib/codingSessions";
import { callHomeTool, homeToolsFor } from "@/lib/codingChildren";
import { appendLogLine } from "@/lib/log";
import type { PersonRow } from "@/types";

/** The server name the agent sees; its tools show up as `home: start_helper`. */
export const HOME_MCP_SERVER = "home";
export interface JsonRpcRequest { jsonrpc?: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> }
export interface JsonRpcResponse { jsonrpc: "2.0"; id: string | number | null; result?: unknown; error?: { code: number; message: string } }

/** Whether `session/new` should name the Home MCP server for this worker (Codex and Claude Code only). */
export function homeMcpOffered(worker: string | null | undefined): boolean { return homeToolsFor(worker).length > 0; }

/** One MCP request from the agent of `sessionId`: initialize, tools/list or tools/call. An error is a JSON-RPC error with a plain sentence the agent can show, never a thrown exception. */
/** Returns null for a notification (no `id`, or a `notifications/` method): JSON-RPC sends no reply to those. */
export async function handleHomeMcpRequest(person: PersonRow, sessionId: string, request: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  if (request.method.startsWith("notifications/") || (request.id === undefined && request.method !== "ping")) return null;
  const id = request.id ?? null;
  const ok = (result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string): JsonRpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });
  const session = getSessionRow(person.id, sessionId);
  if (!session) return fail(-32001, "That session was not found. It may have been deleted.");
  const tools = homeToolsFor(session.worker);
  switch (request.method) {
    case "ping": return ok({});
    // The newer MCP revision has no initialize: a client asks what the server is with server/discover (both programs do when the server is carried over ACP).
    case "server/discover": return ok({ resultType: "complete", ttlMs: 60_000, cacheScope: "private", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, serverInfo: { name: HOME_MCP_SERVER, version: "1" } });
    case "initialize": return ok({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: HOME_MCP_SERVER, version: "1" } });
    case "tools/list": return ok({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
    case "tools/call": {
      const name = typeof request.params?.name === "string" ? request.params.name : "";
      try {
        const made = await callHomeTool(person, sessionId, name, request.params?.arguments ?? {});
        return ok({ content: [{ type: "text", text: `Started a local helper in its own session (${made.child_session_id}). It works on its own; its answer comes back to you as a note in a later turn.` }], isError: false });
      } catch (e) {
        // A refusal is a tool result the agent can read and adapt to, not a protocol failure.
        if (e instanceof CodingSessionError) return ok({ content: [{ type: "text", text: e.message }], isError: true });
        appendLogLine("coding home_tool_failed");
        return ok({ content: [{ type: "text", text: "Home could not start the helper just now. Try again, or ask the person to start it from the session." }], isError: true });
      }
    }
    default: return fail(-32601, "Home does not offer that MCP method.");
  }
}
