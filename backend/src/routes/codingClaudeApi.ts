// The Claude API worker's own routes, /api/code/workers/claude-api: the models the person's key can use and the model and effort of a session.
// Adults only, only with a worker the admin turned on and a key the person saved; no route returns the key.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOutsideAgentAudience } from "@/lib/audience";
import { outsideCredentialReady, outsidePolicyRefusal, outsideSetupLine } from "@/lib/codingOutside";
import { claudeOffer, type ClaudeModel } from "@/lib/codingClaudeApi";
import { getSessionRow, setWorkerChoice, workerChoiceOf } from "@/lib/codingSessions";
import { healSavedKeySwitch } from "@/lib/codingOutsideAdmin";
import type { PersonRow } from "@/types";

export const codingClaudeApiRoutes = apiRouter();
const errors = { 400: "The request is not valid", 401: "Not signed in", 403: "Not allowed", 404: "Not found" };
const refusal = (person: PersonRow): string | null => !isOutsideAgentAudience(person) ? "Only adults can use an outside coding agent. Ask an adult in your home."
  : outsidePolicyRefusal(person.id, "claude-api") ?? (outsideCredentialReady(person.id, "claude-api") ? null : outsideSetupLine("claude-api"));

const Choice = z.object({ id: z.string(), name: z.string() });
const Offer = z.object({
  state: z.enum(["ready", "not_signed_in", "not_responding"]), line: z.string().nullable(), models: z.array(Choice), efforts: z.array(Choice),
  current: z.object({ model: z.string().nullable(), effort: z.string().nullable() }), limits: z.null(),
});
const effortName = (id: string): string => (id === "xhigh" ? "Extra high" : id.charAt(0).toUpperCase() + id.slice(1));
const effortsOf = (models: ClaudeModel[]) => [...new Set(models.flatMap((m) => m.efforts))].map((id) => ({ id, name: effortName(id) }));

// High is what Anthropic does when a request names no effort; without a name here the picker would take the first one, Low.
const defaultEffort = (model: ClaudeModel | undefined): string | null => (model?.efforts.includes("high") ? "high" : model?.efforts[0] ?? null);

const optionsR = createRoute({
  method: "get", path: "/options", tags: ["Code"], summary: "The models and effort levels Anthropic lists for this person's API key", middleware: [requireAuth] as const,
  request: { query: z.object({ fresh: z.enum(["1"]).optional() }) },
  responses: { 200: { content: { "application/json": { schema: Offer } }, description: "Anthropic's own list. A state other than ready comes with a line that says what to do." }, ...errorResponses(errors) },
});
codingClaudeApiRoutes.openapi(optionsR, async (c) => {
  const person = c.get("person"); healSavedKeySwitch(person);
  const no = refusal(person); if (no) return c.json({ error: no }, 403);
  const offer = await claudeOffer(person, c.req.valid("query").fresh === "1");
  c.header("cache-control", "no-store");
  return c.json({ state: offer.state, line: offer.line, models: offer.models.map((m) => ({ id: m.id, name: m.name })), efforts: effortsOf(offer.models), current: { model: offer.models[0]?.id ?? null, effort: defaultEffort(offer.models[0]) }, limits: null }, 200);
});

const sessionIdParam = z.object({ id: z.string().regex(/^csess-[a-z0-9]{6,}$/) });
const View = z.object({ model: z.string().nullable(), effort: z.string().nullable() });
const Body = z.object({ model: z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/).optional(), effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional() }).strict();
const putR = createRoute({ method: "put", path: "/sessions/{id}/choice", tags: ["Code"], summary: "Change the model or effort of a Claude API session; it applies from the next request", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: Body } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: View } }, description: "The choice after the change." }, ...errorResponses(errors) } });
codingClaudeApiRoutes.openapi(putR, async (c) => {
  const person = c.get("person"); const no = refusal(person); if (no) return c.json({ error: no }, 403);
  const { id } = c.req.valid("param"); const body = c.req.valid("json");
  if (getSessionRow(person.id, id)?.worker !== "claude-api") return c.json({ error: "That Claude API session was not found. It may have been deleted." }, 404);
  const offer = await claudeOffer(person);
  if (body.model && offer.models.length && !offer.models.some((m) => m.id === body.model)) return c.json({ error: "Anthropic does not list that model for your key. Pick one from the list." }, 400) as never;
  setWorkerChoice(person.id, id, { ...(body.model ? { model_id: body.model } : {}), ...(body.effort ? { effort: body.effort } : {}) });
  const chosen = workerChoiceOf(id);
  return c.json({ model: chosen.model_id, effort: chosen.effort }, 200);
});
