// A person's own scheduled tasks: list, create, cancel. Adults only; own rows only (rule 6a).
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { scheduleActor } from "@/lib/schedules/guard";
import { cancelTurnSchedule, createTurnSchedule, listTurnSchedules, runTurnScheduleNow, setTurnSchedulePaused, TURN_TEXT_MAX } from "@/lib/schedules/turnSchedules";
import { modelAllowsBackgroundTurns } from "@/lib/schedules/backgroundTurns";
import { currentCompanionId } from "@/lib/companionsApp";

const REFUSED = { error: "Scheduled tasks are for adults signed in on their own profile." };
const View = z.object({ id: z.string(), text: z.string(), once_at: z.string().nullable(), time: z.string().nullable(), days: z.array(z.number()).nullable(), zone: z.string().nullable(), state: z.string(), next_run: z.string().nullable(), folder_id: z.string().nullable(), companion_id: z.string().nullable(), always_notify: z.boolean(), last_run_at: z.string().nullable(), last_outcome: z.string().nullable() });
const Body = z.object({
  text: z.string().min(1).max(TURN_TEXT_MAX),
  once_at: z.string().optional(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  days: z.array(z.number().int().min(1).max(7)).optional(),
  folder_id: z.string().min(1).optional(),
  always_notify: z.boolean().optional(),
}).openapi("TurnScheduleCreate");

const listRoute = createRoute({
  method: "get", path: "/", tags: ["ScheduledJobs"], summary: "List my scheduled tasks", middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ tasks: z.array(View), can_run: z.boolean() }) } }, description: "Own tasks, and whether the model in use may run one unattended." },
    ...errorResponses({ 401: "Sign in to see your tasks", 403: "Not available" }),
  },
});
const createRouteDef = createRoute({
  method: "post", path: "/", tags: ["ScheduledJobs"], summary: "Create a scheduled task", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: Body } }, required: true } },
  responses: {
    200: { content: { "application/json": { schema: View } }, description: "Saved." },
    ...errorResponses({ 400: "The task could not be saved", 401: "Sign in to add a task", 403: "Not available" }),
  },
});
const cancelRoute = createRoute({
  method: "delete", path: "/{id}", tags: ["ScheduledJobs"], summary: "Cancel one of my scheduled tasks", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }) },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Cancelled." },
    ...errorResponses({ 401: "Sign in to cancel a task", 403: "Not available", 404: "No such task of yours" }),
  },
});
const pauseRoute = createRoute({ method: "post", path: "/{id}/pause", tags: ["ScheduledJobs"], summary: "Pause or resume my scheduled task", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }), body: { content: { "application/json": { schema: z.object({ paused: z.boolean() }) } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Updated." }, ...errorResponses({ 401: "Sign in to change a task", 403: "Not available", 404: "No such task of yours" }) },
});
const runRoute = createRoute({ method: "post", path: "/{id}/run", tags: ["ScheduledJobs"], summary: "Run my scheduled task now", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Queued to run now." }, ...errorResponses({ 401: "Sign in to run a task", 403: "Not available", 404: "No such task of yours" }) },
});

export const turnSchedulesRoutes = apiRouter();

turnSchedulesRoutes.openapi(listRoute, async (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  return c.json({ tasks: listTurnSchedules(person.id), can_run: await modelAllowsBackgroundTurns() }, 200);
});

turnSchedulesRoutes.openapi(createRouteDef, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const body = c.req.valid("json");
  const result = createTurnSchedule({ person: { id: person.id, role: person.role }, text: body.text, onceAt: body.once_at, time: body.time, days: body.days, folderId: body.folder_id, alwaysNotify: body.always_notify, companionId: currentCompanionId(person) });
  if (result.ok) return c.json(result.task, 200);
  return result.reason === "not_allowed" ? c.json({ error: result.text }, 403) : c.json({ error: result.text }, 400);
});

turnSchedulesRoutes.openapi(cancelRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  return cancelTurnSchedule(person.id, c.req.valid("param").id) ? c.json({ ok: true as const }, 200) : c.json({ error: "That task is not there any more. Refresh the list and try again." }, 404);
});
turnSchedulesRoutes.openapi(pauseRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const result = setTurnSchedulePaused(person.id, c.req.valid("param").id, c.req.valid("json").paused);
  return result.ok ? c.json({ ok: true as const }, 200) : c.json({ error: result.text }, 404);
});
turnSchedulesRoutes.openapi(runRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const result = runTurnScheduleNow(person.id, c.req.valid("param").id);
  return result.ok ? c.json({ ok: true as const }, 200) : c.json({ error: result.text }, 404);
});
