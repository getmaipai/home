// CODE-STACK-01 H1: Settings, Coding, "What coding runs on". Owner and admin only: the engine, the coding model and the
// Splash draft with their state and disk size, and an Install or Remove for each piece that allows one. The words of a
// refusal are the Stack's or lib/stackCodingPieces.ts's, already plain sentences with the next step; they pass through.
// Removing a piece while Coding is on is refused here (turn Coding off first). Phase 1 installs no client (the plan note).
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { codeReady } from "@/lib/codeReady";
import { CodingPieceError, installCodingPiece, listCodingPieces } from "@/lib/stackCodingPieces";

export const stackCodingRoutes = apiRouter();

const PieceId = z.enum(["engine", "model", "draft"]);
const PieceSchema = z.object({
  id: PieceId, name: z.string().describe("What the Stack runs or stores: splash, llama-server or the model id."), label: z.string(), summary: z.string(),
  state: z.enum(["installed", "installing", "notInstalled", "failed", "unsupported"]),
  size_bytes: z.number().nullable().describe("Bytes on disk when installed, the pinned download size otherwise, null when the Stack states none."),
  percent: z.number().nullable(), failure: z.string().nullable(),
  can_install: z.boolean(), install_block: z.string().nullable(), can_remove: z.boolean(), remove_block: z.string().nullable(),
});
const ListSchema = z.object({
  stack: z.enum(["ok", "unreachable"]), message: z.string().nullable(), coding_enabled: z.boolean(),
  engine: z.enum(["splash", "llama-server"]).nullable().describe("The engine the Stack chose for coding on this computer."),
  missing: z.string().nullable().describe("The first piece coding cannot run without, as a sentence; null when coding has what it needs. Coding keys show suspended while this is set."),
  pieces: z.array(PieceSchema),
});
const params = z.object({ id: PieceId });
const refusals = errorResponses({ 401: "Not signed in", 403: "Admins only", 404: "No such piece", 409: "It cannot be installed or removed right now (the message says why)", 503: "The engine is not answering" });

function failure(c: { json: (body: unknown, status: never) => Response }, error: unknown): Response {
  if (error instanceof CodingPieceError) return c.json({ error: error.message, code: error.code }, error.status as never);
  throw error;
}

const listRoute = createRoute({
  method: "get", path: "/pieces", tags: ["Coding"], summary: "The pieces local coding runs on, with state and disk size", middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: ListSchema } }, description: "The engine, the coding model and the Splash draft. With the engine unreachable the list is empty and `message` says what to do." }, ...refusals },
});
stackCodingRoutes.openapi(listRoute, async (c) => c.json(await listCodingPieces(), 200));

const installRoute = createRoute({
  method: "post", path: "/pieces/{id}/install", tags: ["Coding"], summary: "Install one coding piece (progress on the install strip)", middleware: [requireRole("owner", "admin")] as const,
  request: { params },
  responses: { 202: { content: { "application/json": { schema: z.object({ job: z.string().nullable(), piece: PieceId }) } }, description: "Started." }, ...refusals },
});
stackCodingRoutes.openapi(installRoute, async (c) => {
  try { return c.json(await installCodingPiece(c.req.valid("param").id), 202); }
  catch (error) { return failure(c, error) as never; }
});

import { codingModeReadiness } from "@/lib/codingMode";
const modeRoute = createRoute({ method:"get", path:"/mode", tags:["Coding"], summary:"Coding readiness: what is still needed before Code sessions and outside coding tools work", middleware:[requireRole("owner","admin")] as const,
  responses:{ 200:{ content:{"application/json":{schema:z.object({readiness:z.unknown()})}},description:"The readiness record. Coding rides the chat engine's lanes, so there is no mode to switch." }, ...refusals } });
stackCodingRoutes.openapi(modeRoute, async c => c.json({ readiness: await codingModeReadiness() },200));

const ItemSchema = z.object({ id: z.enum(["coding_on", "not_paused", "engine", "model", "folder", "sandbox", "exec", "gateway", "agents"]), ok: z.boolean(), say: z.string(), who: z.enum(["an admin", "the computer's owner", "nobody"]), optional: z.literal(true).optional().describe("Advisory: a red optional item never keeps Code from being ready.") });
const readyRoute = createRoute({
  method: "get", path: "/ready", tags: ["Coding"], summary: "Can this home run a Code session and an outside coding tool right now, and what is missing", middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({
    ready: z.boolean(), first_missing: z.object({ id: ItemSchema.shape.id, say: z.string(), who: ItemSchema.shape.who }).nullable(), items: z.array(ItemSchema),
    tiers: z.object({ standard: z.literal("on"), boost: z.enum(["on", "off"]), max: z.enum(["on", "off"]) }),
    gateway: z.object({ loopback_url: z.string(), away_access: z.boolean(), sandbox_url: z.string() }),
    network_allowlist: z.object({ hosts: z.array(z.string()), state: z.enum(["none", "enforced", "not_enforced", "unknown"]), say: z.string() }),
  }) } }, description: "Plain-word checks in order; `first_missing` is the one to fix first. Read-only." } },
});
stackCodingRoutes.openapi(readyRoute, async (c) => c.json(await codeReady(), 200));
