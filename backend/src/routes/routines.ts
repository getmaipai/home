// HOME-06: describe a routine in plain words and get a DRAFT of schedule entries back. Writes nothing; accepting an entry
// uses the existing POST /api/turn-schedules, so its limits and age rules apply unchanged. Adults only, own profile.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { draftRoutine, RoutineEntry, ROUTINE_TEXT_MAX } from "@/lib/schedules/routineDraft";

const Body = z.object({ text: z.string().min(1).max(ROUTINE_TEXT_MAX) }).openapi("RoutineDraftRequest");
const Draft = z.object({ entries: z.array(RoutineEntry), warnings: z.array(z.string()) }).openapi("RoutineDraft");

const draftRouteDef = createRoute({
  method: "post", path: "/draft", tags: ["ScheduledJobs"], summary: "Draft a routine from plain words (saves nothing)", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: Body } }, required: true } },
  responses: {
    200: { content: { "application/json": { schema: Draft } }, description: "Draft entries to review. Nothing is created." },
    ...errorResponses({ 400: "Nothing to draft from", 401: "Sign in to draft a routine", 403: "Not available", 502: "The draft could not be read", 503: "The draft model is not available" }),
  },
});

export const routinesRoutes = apiRouter();

routinesRoutes.openapi(draftRouteDef, async (c) => {
  const person = c.get("person");
  const result = await draftRoutine(c.req.valid("json").text, { id: person.id, role: person.role });
  if (result.ok) return c.json({ entries: result.entries, warnings: result.warnings }, 200);
  const status = result.reason === "not_allowed" ? 403 : result.reason === "empty" ? 400 : result.reason === "unreadable" ? 502 : 503;
  return c.json({ error: result.text }, status);
});
