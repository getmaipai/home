// HOME-08: the read-only MCP door to one person's notes, for outside agents on the home network
// (docs/design/notes-2026-12-22.md, "MCP door: credentials review"). A personal API key with the `notes` scope is the only credential.
import { createHash } from "node:crypto";
import { z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { apiRouter } from "@/lib/openapi";
import { requireApiKey } from "@/middleware/auth";
import { API_KEY_REFUSAL, keyOriginOf } from "@/lib/apiKeys";
import { rateRefusal } from "@/lib/codeGate";
import type { Context } from "hono";
import { getClientIp } from "@/lib/secretThrottle";
import { audienceBand } from "@/lib/audience";
import type { NotesActor } from "@/lib/notes/access";
import { listNotes, readNote } from "@/lib/notes/store";
import { searchNotes } from "@/lib/notes/search";
import { recordToolAudit } from "@/lib/toolAudit";
import type { AppEnv, PersonRow } from "@/types";

const summary = ({ id, title, scope, path, snippet }: { id: string; title: string; scope: string; path: string; snippet: string }) => ({ id, title, scope, path, snippet });
export const MAX_LIST_ROWS = 100;
export const MAX_READ_BYTES = 32 * 1024;
const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }] });

function mcpServerFor(person: PersonRow): McpServer {
  const actor: NotesActor = { id: person.id, role: person.role };
  const audit = (action: string) => recordToolAudit({ personId: person.id, tool: "notes_mcp", action, decision: "do", band: audienceBand(person) });
  const server = new McpServer({ name: "maipai-home-notes", version: "1.0.0" });
  server.registerTool("notes_list", { description: "List the notes this person may see, without full content (at most 100; the answer says how many more exist)." }, async () => {
    audit("list");
    const all = listNotes(actor);
    const more = Math.max(0, all.length - MAX_LIST_ROWS);
    return reply({ notes: all.slice(0, MAX_LIST_ROWS).map(summary), ...(more ? { more_not_shown: more, message: `${more} more not shown` } : {}) });
  });
  server.registerTool("notes_search", { description: "Search this person's notes and the household notes they may see.", inputSchema: { query: z.string().min(1).max(500), limit: z.number().int().min(1).max(30).optional() } }, async ({ query, limit }) => {
    audit("search");
    return reply({ notes: searchNotes(actor, query, { limit: limit ?? 10 }).slice(0, limit ?? 10).map(summary) });
  });
  server.registerTool("notes_read", { description: "Read one note by id; the answer carries the content and its hash.", inputSchema: { ref: z.string().min(1).max(200) } }, async ({ ref }) => {
    audit("read");
    const note = readNote(actor, ref);
    if (!note) { refuse(person, "not_found"); return { isError: true, ...reply("Note not found.") }; }
    const bytes = Buffer.from(note.content, "utf8");
    const truncated = bytes.length > MAX_READ_BYTES;
    const content = truncated ? new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, MAX_READ_BYTES)).replace(/\uFFFD+$/, "") : note.content;
    return reply({ id: note.id, title: note.title, scope: note.scope, path: note.path, content, hash: createHash("sha256").update(note.content).digest("hex"),
      ...(truncated ? { truncated: true, message: `Content truncated at ${MAX_READ_BYTES / 1024} KB; the note is ${Math.ceil(bytes.length / 1024)} KB.` } : {}) });
  });
  return server;
}

/** A refusal row: the tool, a reason code and the band. Never the key, the query, a note id or any note text. */
function refuse(person: PersonRow, code: string): void {
  recordToolAudit({ personId: person.id, tool: "notes_mcp", action: `refused:${code}`, decision: "never", band: audienceBand(person) });
}
const jsonRpcError = (code: number, message: string) => ({ jsonrpc: "2.0", id: null, error: { code, message } });

export const notesMcpRoutes = apiRouter();
// A key that does not open (unknown, wrong secret, expired, revoked, wrong scope) writes no audit row: the secret is not verified, so
// anyone who knows a key id could otherwise fill that person's audit trail. Only refusals after a verified secret are recorded.
const door = { refuse: (c: Context<AppEnv>) => c.json({ error: "Unauthorized", message: API_KEY_REFUSAL }, 401) };
/** At most one 429 audit row per key per minute, so a flood after sign-in stays bounded. */
const lastRateRow = new Map<string, number>();
function auditRateLimited(keyId: string, person: PersonRow): void {
  const now = Date.now();
  if (now - (lastRateRow.get(keyId) ?? 0) < 60_000) return;
  if (lastRateRow.size > 1000) lastRateRow.clear();
  lastRateRow.set(keyId, now);
  refuse(person, "429");
}
notesMcpRoutes.all("/", requireApiKey("notes", door), async (c, next) => {
  const person = c.get("person");
  const key = c.get("apiKey")!;
  const limited = rateRefusal(key.id, key.requestsPerMinute);
  if (limited) { auditRateLimited(key.id, person); c.header("Retry-After", String(limited.retryAfter)); return c.json({ error: limited.message }, 429); }
  if (keyOriginOf(getClientIp(c))?.place !== "home_network") { refuse(person, "403"); return c.json({ error: "The notes door answers on the home network only. Connect from inside the home." }, 403); }
  await next();
}, bodyLimit({ maxSize: 64 * 1024, onError: (c) => { refuse(c.get("person"), "413"); return c.json({ error: "The request is over 64 KB. Send a shorter request." }, 413); } }), async (c) => {
  const person = c.get("person");
  let parsed: unknown;
  try { parsed = await c.req.json(); } catch { refuse(person, "400"); return c.json(jsonRpcError(-32700, "The body is not valid JSON. Send one JSON-RPC request."), 400); }
  if (Array.isArray(parsed)) { refuse(person, "400"); return c.json(jsonRpcError(-32600, "Batches are not accepted. Send one request at a time."), 400); }
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await mcpServerFor(person).connect(transport);
  const res = await transport.handleRequest(c.req.raw, { parsedBody: parsed });
  if (res.status === 400) refuse(person, "400");
  return res;
});
