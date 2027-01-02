// P2-T8 (decision 26): /api/code/sessions/{id}/children. Thin: every rule (who may start whom, depth, the cap, the worktree, the lane) lives in lib/codingChildren.ts.
// Signed-in person, own sessions only; a refusal says what went wrong and what to do.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { CodingSessionError, CodingSessionListed, codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import { childrenOf, spawnChild, SpawnChildInput } from "@/lib/codingChildren";
import { setLocalReadyCheck } from "@/lib/codingLocalReady";
import { codingReadiness, readinessLineFor } from "@/lib/codingReadiness";
import { isOwnerOrAdmin } from "@/lib/access";

// Handed in from here, outside the coding modules' import cycle (lib/codingLocalReady.ts says why).
setLocalReadyCheck(async (person) => {
  const readiness = await codingReadiness({ fresh: true });
  return readiness.ready ? null : readinessLineFor(readiness, isOwnerOrAdmin(person));
});

export const codingChildrenRoutes = apiRouter();
const STATUS = { not_allowed: 403, not_found: 404, bad_input: 400, busy: 409 } as const;
const failure = (e: unknown): { status: 400 | 403 | 404 | 409; error: string } | null => (e instanceof CodingSessionError ? { status: STATUS[e.code], error: e.message } : null);
const errors = { 400: "The request is not valid", 401: "Not signed in", 403: "Not allowed", 404: "Not found", 409: "The helper limit is reached, or the agent is not ready (the error says why and what to do)" };
const params = z.object({ id: z.string().regex(/^csess-[a-z0-9]{6,}$/) });
const Child = z.object({ session_id: z.string(), title: z.string(), worker: z.enum(["local", "claude-code", "codex", "claude-api"]), kind: z.enum(["delegate", "helper", "review"]), state: z.string(), usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }), created_at: z.string(), last_activity_at: z.string() });
const Worktree = z.object({ id: z.string(), project_id: z.string(), session_id: z.string().nullable(), branch: z.string(), base_branch: z.string(), state: z.enum(["active", "finished", "removed"]) }).passthrough();

const spawnR = createRoute({
  method: "post", path: "/{id}/children", tags: ["Code"], summary: "Start a helper session of this session (its own worktree and lane; one level, at most the household's helper limit)", middleware: [requireAuth] as const,
  request: { params, body: { content: { "application/json": { schema: SpawnChildInput } } } },
  responses: { 201: { content: { "application/json": { schema: z.object({ child: CodingSessionListed, turn_id: z.string(), worktree: Worktree.nullable(), worktree_error: z.string().nullable() }) } }, description: "The helper, its first turn and its worktree (null when the session is not in a project)." }, ...errorResponses(errors) },
});
codingChildrenRoutes.openapi(spawnR, async (c) => {
  try { return c.json(await spawnChild(c.get("person"), c.req.valid("param").id, c.req.valid("json")), 201); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const listR = createRoute({
  method: "get", path: "/{id}/children", tags: ["Code"], summary: "This session's live helpers, with their state and tokens", middleware: [requireAuth] as const,
  request: { params },
  responses: { 200: { content: { "application/json": { schema: z.object({ children: z.array(Child) }) } }, description: "Oldest first." }, ...errorResponses(errors) },
});
codingChildrenRoutes.openapi(listR, (c) => {
  const person = c.get("person"); const id = c.req.valid("param").id;
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  return getSessionRow(person.id, id) ? c.json({ children: childrenOf(person, id) }, 200) : c.json({ error: "That session was not found. It may have been deleted." }, 404);
});
