// P2 items 11 and 12, read only, mounted beside the Code session routes at /api/code/sessions:
//   GET /{id}/commands       the outside agent's own slash commands for this session (names, descriptions, hints)
//   GET /{id}/context-files  which instruction files the agent will read in the session's folder, and whether the person's own MCP tools are set up
// Neither returns file text, tool names or values. The commands are what the adapter listed for this session on its latest turn.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOutsideAgentAudience } from "@/lib/audience";
import { usesAcp } from "@/lib/codingAcp";
import { codingWorkspace } from "@/lib/codingShare";
import { CodingSessionError, codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import { nativeCommandViews } from "@/lib/codingNativeCommands";
import { instructionFilesIn, mcpPresence } from "@/lib/codingContextFiles";
import type { PersonRow } from "@/types";

export const codingNativeContextRoutes = apiRouter();
const errors = { 400: "The request is not valid", 401: "Not signed in", 403: "Not allowed", 404: "Not found" };
const sessionIdParam = z.object({ id: z.string().regex(/^csess-[a-z0-9]{6,}$/) });
const WORKER_LINE = "Only adults can use an outside coding agent. Ask an adult in your home.";

function owned(person: PersonRow, id: string) {
  const refusal = codingSessionRefusal(person);
  if (refusal) throw new CodingSessionError("not_allowed", refusal);
  const row = getSessionRow(person.id, id);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  return row;
}
const STATUS = { not_allowed: 403, not_found: 404, bad_input: 400, busy: 409 } as const;
const failure = (e: unknown): { status: 400 | 403 | 404 | 409; error: string } | null => (e instanceof CodingSessionError ? { status: STATUS[e.code], error: e.message } : null);

const Command = z.object({ name: z.string(), description: z.string(), hint: z.string().nullable(), home_owns_name: z.boolean() });
const commandsR = createRoute({
  method: "get", path: "/{id}/commands", tags: ["Code"], summary: "The outside agent's own slash commands for this session, as the program listed them on its latest turn", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({
    worker: z.string(), available: z.boolean(), commands: z.array(Command),
    note: z.string().nullable(),
  }) } }, description: "Names, descriptions and hints. home_owns_name is true when Home has a command with the same name: Home's wins and the composer hides the agent's." }, ...errorResponses(errors) },
});
codingNativeContextRoutes.openapi(commandsR, (c) => {
  try {
    const person = c.get("person"); const row = owned(person, c.req.valid("param").id);
    const worker = String(row.worker ?? "local");
    if (!usesAcp(worker)) return c.json({ worker, available: false, commands: [], note: null }, 200);
    if (!isOutsideAgentAudience(person)) return c.json({ error: WORKER_LINE }, 403) as never;
    const commands = nativeCommandViews(row.id);
    return c.json({ worker, available: commands.length > 0, commands, note: commands.length ? null : "The agent lists its commands after the first message of the session." }, 200);
  } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status) as never; throw e; }
});

const filesR = createRoute({
  method: "get", path: "/{id}/context-files", tags: ["Code"], summary: "The instruction files in the session's folder the agent reads itself, and whether the person's own MCP tools are set up (yes or no per agent)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({
    worker: z.string(),
    files: z.array(z.object({ path: z.string(), read_by: z.array(z.enum(["claude-code", "codex"])), read_by_this_session: z.boolean() })),
    mcp: z.array(z.object({ worker: z.enum(["claude-code", "codex"]), present: z.boolean() })),
  }) } }, description: "Relative paths inside the session's folder only. mcp says whether the person's own config home holds at least one MCP server for each agent; nothing about what it is." }, ...errorResponses(errors) },
});
codingNativeContextRoutes.openapi(filesR, async (c) => {
  try {
    const person = c.get("person"); const row = owned(person, c.req.valid("param").id);
    const worker = String(row.worker ?? "local");
    if (!isOutsideAgentAudience(person)) return c.json({ worker, files: [], mcp: [] }, 200);
    const files = (await instructionFilesIn(codingWorkspace(person.id, row.id))).map((f) => ({ ...f, read_by_this_session: (f.read_by as string[]).includes(worker) }));
    return c.json({ worker, files, mcp: await mcpPresence(person.id) }, 200);
  } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status) as never; throw e; }
});
