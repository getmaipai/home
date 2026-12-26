// CODE-FIX-02: GET /api/code/readiness, whether a Code message can run right now (additive). Any person who may use Code reads it; the wording is the owner's or admin's
// detail, or the plain line for everyone else. The probe and the sentences live in lib/codingReadiness.ts; nothing here starts or changes anything.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { codingSessionRefusal } from "@/lib/codingSessions";
import { codingReadiness, readinessLineFor } from "@/lib/codingReadiness";
import { isOwnerOrAdmin } from "@/lib/access";
import { getHubComputerLabel } from "@/lib/hubIdentity";
import { codingModelName } from "@/lib/codingContext";

export const codeReadinessRoutes = apiRouter();

const Readiness = z.object({
  ready: z.boolean(),
  reason: z.string().describe("One reason code, `ready` when a message can run; for logs and tests, never shown to a person."),
  line: z.string().nullable().describe("The plain sentence with the next step; null when ready."),
  can_fix: z.boolean().describe("True for an owner or admin: the line names the fix and the app shows a Repairs link."),
  checks: z.array(z.object({ id: z.enum(["engine_model", "workspace", "sandbox"]), ok: z.boolean(), line: z.string().nullable().describe("What to do, for an owner or admin only; null when ok or for anyone else.") })).describe("CODE-09: the engine and model, the workspace folder and the sandbox, each ready or not."),
  computer: z.string().describe("CODE-UI-04: the computer a new session runs on (this hub)."),
  model_name: z.string().nullable().describe("CODE-UI-04: the Stack's own words for the running coding model; null when it names none."),
});
const readinessR = createRoute({
  method: "get", path: "/", tags: ["Code"], summary: "Can a Code message run right now, and if not, why and what to do", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: Readiness } }, description: "Read-only; shared for a few seconds." }, ...errorResponses({ 401: "Not signed in", 403: "Coding is not available to this person" }) },
});
codeReadinessRoutes.openapi(readinessR, async (c) => {
  const person = c.get("person");
  const refusal = codingSessionRefusal(person);
  if (refusal) return c.json({ error: refusal }, 403);
  const canFix = isOwnerOrAdmin(person);
  const readiness = await codingReadiness();
  return c.json({ ready: readiness.ready, reason: readiness.reason, line: readiness.ready ? null : readinessLineFor(readiness, canFix), checks: readiness.checks.map((k) => ({ id: k.id, ok: k.ok, line: !k.ok && canFix ? k.say : null })), can_fix: canFix, computer: getHubComputerLabel(), model_name: await codingModelName() }, 200);
});
