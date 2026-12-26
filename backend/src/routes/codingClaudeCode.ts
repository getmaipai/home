// The Claude Code worker's own routes, /api/code/workers/claude-code: the model and effort chosen for a session. What the program offers is read from the program itself
// (recorded with the session's first turn), never listed here. Adults only, and only a person who connected their own Claude account; no route returns a login or a key.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOutsideAgentAudience } from "@/lib/audience";
import { acpChoicesOf, contextMeterOf, outsideCredentialReady, outsideSetupLine } from "@/lib/codingOutside";
import { getSessionRow, setWorkerChoice, workerChoiceOf } from "@/lib/codingSessions";
import { claudeContextNote } from "@/lib/codingWorkers/claudeCode";
import type { PersonRow } from "@/types";

export const codingClaudeCodeRoutes = apiRouter();
const errors = { 400: "The request is not valid", 401: "Not signed in", 403: "Not allowed", 404: "Not found" };
const refusal = (person: PersonRow): string | null => !isOutsideAgentAudience(person) ? "Only adults can use an outside coding agent. Ask an adult in your home."
  : !outsideCredentialReady(person.id, "claude-code") ? outsideSetupLine("claude-code") : null;
const sessionIdParam = z.object({ id: z.string().regex(/^csess-[a-z0-9]{6,}$/) });
const Choice = z.object({ id: z.string(), name: z.string() });
const View = z.object({
  model_id: z.string().nullable(), effort: z.string().nullable(),
  models: z.array(Choice), efforts: z.array(z.object({ id: z.string(), values: z.array(z.string()) })),
  context: z.object({ used: z.number(), size: z.number() }).nullable(), context_line: z.string().nullable(),
});
const own = (person: PersonRow, id: string): boolean => getSessionRow(person.id, id)?.worker === "claude-code";
const view = (id: string) => { const c = workerChoiceOf(id); const offered = acpChoicesOf(id); const meter = contextMeterOf(id); return { ...c, models: offered?.models ?? [], efforts: offered?.efforts ?? [], context: meter, context_line: claudeContextNote(meter) }; };

const getR = createRoute({ method: "get", path: "/sessions/{id}/choice", tags: ["Code"], summary: "The model and effort chosen for a Claude Code session, what the program offered, and its context meter", middleware: [requireAuth] as const,
  request: { params: sessionIdParam }, responses: { 200: { content: { "application/json": { schema: View } }, description: "The choice; null means the program's own default." }, ...errorResponses(errors) } });
codingClaudeCodeRoutes.openapi(getR, (c) => {
  const person = c.get("person"); const no = refusal(person); if (no) return c.json({ error: no }, 403);
  const { id } = c.req.valid("param");
  if (!own(person, id)) return c.json({ error: "That Claude Code session was not found. It may have been deleted." }, 404);
  return c.json(view(id), 200);
});
const Body = z.object({ model_id: z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]*$/).nullable().optional(), effort: z.string().max(60).regex(/^[A-Za-z0-9_-]+$/).nullable().optional() });
const putR = createRoute({ method: "put", path: "/sessions/{id}/choice", tags: ["Code"], summary: "Change the model or effort of a Claude Code session; it applies from the next message", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: Body } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: View } }, description: "The choice after the change." }, ...errorResponses(errors) } });
codingClaudeCodeRoutes.openapi(putR, (c) => {
  const person = c.get("person"); const no = refusal(person); if (no) return c.json({ error: no }, 403);
  const { id } = c.req.valid("param"); const body = c.req.valid("json");
  if (!own(person, id)) return c.json({ error: "That Claude Code session was not found. It may have been deleted." }, 404);
  const offered = acpChoicesOf(id);
  if (body.model_id && offered?.models.length && !offered.models.some((m) => m.id === body.model_id)) return c.json({ error: "Claude Code does not offer that model. Pick one from the list." }, 400) as never;
  if (body.effort && offered?.efforts.length && !offered.efforts.some((e) => e.values.includes(body.effort!))) return c.json({ error: "Claude Code does not offer that effort level. Pick one from the list." }, 400) as never;
  setWorkerChoice(person.id, id, { ...("model_id" in body ? { model_id: body.model_id ?? null } : {}), ...("effort" in body ? { effort: body.effort ?? null } : {}) });
  return c.json(view(id), 200);
});
