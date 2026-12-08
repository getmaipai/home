// TIER-HOME-03: the Max window and a job's "run it lower now?" answer (TIER-PRIO-07). What is left of the old
// `/api/ai` card routes after the Stack took every model choice (STACK-MODELS-HOME-01: the shared page's forwarder is routes/aiStack.ts). These
// are Home's own: they are about who holds the computer right now, not about which model a level uses.
import { maxEstimates } from "@/lib/chatTransitions";
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth, requireRole } from "@/middleware/auth";
import { activeProfileLine, answerFitAsk, currentMaxWindow, endMaxWindow, pendingFitAsk } from "@/lib/jobs/householdQueue";
import { closedAppsLines } from "@/lib/jobs/closeApps";
import { isOwnerOrAdmin } from "@/lib/access";

export const aiTiersRoutes = apiRouter();

const refusals = errorResponses({ 401: "Not signed in", 403: "Admins only", 404: "Not found", 409: "It cannot be done right now (the message says why)", 503: "The engine is not answering" });

const MAX_RUNNING_LINE = "A Max job is running and other jobs wait. Stop it and chat returns to normal.";
const windowRoute = createRoute({
  method: "get", path: "/tier-window", tags: ["AI"], summary: "Whether a Max job holds the computer, what each category does meanwhile and which apps were closed, for admins only (TIER-HOME-03, TIER-PRIO-05)",
  middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ open: z.boolean(), minutes_left: z.number().int().nullable(), line: z.string().nullable(), profile: z.string().nullable(), closed_apps: z.array(z.string()) }) } }, description: "The open Max window, if any." }, ...refusals },
});
aiTiersRoutes.openapi(windowRoute, async (c) => {
  const open = await currentMaxWindow();
  return c.json({ open: open !== null, minutes_left: open?.minutesLeft ?? null, line: open ? MAX_RUNNING_LINE : null, profile: await activeProfileLine(), closed_apps: closedAppsLines() }, 200);
});
const stopWindowRoute = createRoute({
  method: "post", path: "/tier-window/stop", tags: ["AI"], summary: "Stop the running Max job so the room and chat come back (TIER-HOME-03)",
  middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ stopped: z.boolean() }) } }, description: "True when a Max job was running and has been stopped." }, ...refusals },
});
aiTiersRoutes.openapi(stopWindowRoute, async (c) => c.json({ stopped: await endMaxWindow() }, 200));

const jobAskRoute = createRoute({
  method: "post", path: "/jobs/{id}/fit-answer", tags: ["AI"], summary: "Answer a job's question: run it at the lower tier now (allow) or keep waiting for the tier that was picked (wait) (TIER-PRIO-07)",
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().openapi({ param: { name: "id", in: "path" } }) }), body: { content: { "application/json": { schema: z.object({ answer: z.enum(["allow", "wait"]) }) } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: z.object({ answered: z.boolean() }) } }, description: "True when the question was open and is now answered; false when there is nothing to answer (it already started, was answered, or timed out into waiting)." }, ...refusals },
});
aiTiersRoutes.openapi(jobAskRoute, (c) => {
  const person = c.get("person");
  const id = c.req.valid("param").id;
  const ask = pendingFitAsk(id);
  // Only the person who made the job, or an admin, can answer for it.
  if (ask && ask.personId !== person.id && !isOwnerOrAdmin(person)) return c.json({ error: "Only the person who made this, or an admin, can answer.", code: "forbidden" }, 403) as never;
  return c.json({ answered: ask ? answerFitAsk(id, c.req.valid("json").answer) : false }, 200);
});
