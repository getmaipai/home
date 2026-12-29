// A person's own scheduled tasks: list, create, cancel. Adults only; own rows only (rule 6a).
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { scheduleActor } from "@/lib/schedules/guard";
import { cancelTurnSchedule, createTurnSchedule, listTurnSchedules, runTurnScheduleNow, setTurnSchedulePaused, setTurnScheduleSkill, TURN_TEXT_MAX } from "@/lib/schedules/turnSchedules";
import { modelAllowsBackgroundTurns } from "@/lib/schedules/backgroundTurns";
import { currentCompanionId } from "@/lib/companionsApp";
import { DEFAULT_GRANT_DAYS, DEFAULT_GRANT_USES, GRANT_KINDS, MAX_GRANT_DAYS, MAX_GRANT_USES, createGrant, isNeverGrantable, listGrantUses, listGrants, revokeGrant } from "@/lib/taskGrants";

const REFUSED = { error: "Scheduled tasks are for adults signed in on their own profile." };
const View = z.object({ id: z.string(), text: z.string(), once_at: z.string().nullable(), time: z.string().nullable(), days: z.array(z.number()).nullable(), zone: z.string().nullable(), state: z.string(), next_run: z.string().nullable(), folder_id: z.string().nullable(), companion_id: z.string().nullable(), always_notify: z.boolean(), last_run_at: z.string().nullable(), last_outcome: z.string().nullable(), skill_id: z.string().nullable() });
const GrantBody = z.object({ kind: z.string().min(1).max(60), uses: z.number().int().min(1).max(MAX_GRANT_USES).optional(), expires_days: z.number().int().min(1).max(MAX_GRANT_DAYS).optional(), scope_note: z.string().max(200).optional() }).openapi("TaskGrantInput");
const GrantView = z.object({ id: z.string(), kind: z.string(), label: z.string(), uses_left: z.number(), uses_max: z.number(), expires_at: z.string(), scope_note: z.string(), state: z.enum(["live", "used_up", "expired", "revoked"]) });
const GrantUseView = z.object({ id: z.string(), grant_id: z.string(), kind: z.string(), summary: z.string(), at: z.string(), undo_id: z.string().nullable() });
const Body = z.object({
  text: z.string().min(1).max(TURN_TEXT_MAX),
  once_at: z.string().optional(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  days: z.array(z.number().int().min(1).max(7)).optional(),
  folder_id: z.string().min(1).optional(),
  /** HOME-10: a saved skill whose instructions apply when the task runs. */
  skill_id: z.string().min(1).optional(),
  always_notify: z.boolean().optional(),
  /** TASK-05: what the person lets this task do without asking, ticked at hand-off. Absent or empty means nothing. */
  grants: z.array(GrantBody).max(GRANT_KINDS.length).optional(),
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
const skillRoute = createRoute({ method: "put", path: "/{id}/skill", tags: ["ScheduledJobs"], summary: "Choose the saved skill my scheduled task uses", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }), body: { content: { "application/json": { schema: z.object({ skill_id: z.string().min(1).nullable() }) } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: View } }, description: "Updated." }, ...errorResponses({ 400: "That skill cannot be used", 401: "Sign in to change a task", 403: "Not available", 404: "No such task of yours" }) },
});
const runRoute = createRoute({ method: "post", path: "/{id}/run", tags: ["ScheduledJobs"], summary: "Run my scheduled task now", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Queued to run now." }, ...errorResponses({ 401: "Sign in to run a task", 403: "Not available", 404: "No such task of yours" }) },
});

const kindsRoute = createRoute({ method: "get", path: "/grant-kinds", tags: ["ScheduledJobs"], summary: "What a task may be allowed to do without asking", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ kinds: z.array(z.object({ kind: z.string(), label: z.string(), undoable: z.boolean() })), default_uses: z.number(), default_days: z.number() }) } }, description: "The closed list, with the defaults." }, ...errorResponses({ 401: "Sign in to see this", 403: "Not available" }) },
});
const grantsListRoute = createRoute({ method: "get", path: "/{id}/grants", tags: ["ScheduledJobs"], summary: "The grants and grant history of one of my tasks", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ grants: z.array(GrantView), uses: z.array(GrantUseView) }) } }, description: "Own task only." }, ...errorResponses({ 401: "Sign in to see this", 403: "Not available" }) },
});
const grantAddRoute = createRoute({ method: "post", path: "/{id}/grants", tags: ["ScheduledJobs"], summary: "Let one of my tasks do something without asking", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }), body: { content: { "application/json": { schema: GrantBody } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: GrantView } }, description: "Saved." }, ...errorResponses({ 400: "That cannot be allowed", 401: "Sign in to change a task", 403: "Not available" }) },
});
const grantRevokeRoute = createRoute({ method: "delete", path: "/{id}/grants/{grantId}", tags: ["ScheduledJobs"], summary: "Take back what a task may do without asking", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1), grantId: z.string().min(1) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Revoked." }, ...errorResponses({ 401: "Sign in to change a task", 403: "Not available", 404: "No such grant of yours" }) },
});

export const turnSchedulesRoutes = apiRouter();

turnSchedulesRoutes.openapi(kindsRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  return c.json({ kinds: GRANT_KINDS.map(({ kind, label, undoable }) => ({ kind, label, undoable })), default_uses: DEFAULT_GRANT_USES, default_days: DEFAULT_GRANT_DAYS }, 200);
});
turnSchedulesRoutes.openapi(grantsListRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const id = c.req.valid("param").id;
  return c.json({ grants: listGrants(person.id, id), uses: listGrantUses(person.id, id) }, 200);
});
turnSchedulesRoutes.openapi(grantAddRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const result = createGrant({ person: { id: person.id, role: person.role }, taskId: c.req.valid("param").id, grant: c.req.valid("json") });
  return result.ok ? c.json(result.grant, 200) : c.json({ error: result.text }, result.reason === "not_allowed" ? 403 : 400);
});
turnSchedulesRoutes.openapi(grantRevokeRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  return revokeGrant(person.id, c.req.valid("param").grantId) ? c.json({ ok: true as const }, 200) : c.json({ error: "That permission is not there any more. Refresh the list and try again." }, 404);
});

turnSchedulesRoutes.openapi(listRoute, async (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  return c.json({ tasks: listTurnSchedules(person.id), can_run: await modelAllowsBackgroundTurns() }, 200);
});

turnSchedulesRoutes.openapi(createRouteDef, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const body = c.req.valid("json");
  // TASK-05: a grant that can never be given, or is not on the list, stops the whole hand-off before anything is saved.
  for (const grant of body.grants ?? []) {
    if (isNeverGrantable(grant.kind)) return c.json({ error: "That always needs you. Buying, moving money, writing to someone new, deleting, changing a password and acting for someone else can never be allowed without asking." }, 400);
    if (!GRANT_KINDS.some((item) => item.kind === grant.kind)) return c.json({ error: "Pick one of the actions on the list." }, 400);
  }
  const result = createTurnSchedule({ person: { id: person.id, role: person.role }, text: body.text, onceAt: body.once_at, time: body.time, days: body.days, folderId: body.folder_id, skillId: body.skill_id, alwaysNotify: body.always_notify, companionId: currentCompanionId(person) });
  if (result.ok) {
    for (const grant of body.grants ?? []) createGrant({ person: { id: person.id, role: person.role }, taskId: result.task.id, grant });
    return c.json(result.task, 200);
  }
  return result.reason === "not_allowed" ? c.json({ error: result.text }, 403) : c.json({ error: result.text }, 400);
});

turnSchedulesRoutes.openapi(cancelRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const stopped = cancelTurnSchedule(person.id, c.req.valid("param").id);
  if (stopped === "stopped") return c.json({ ok: true as const }, 200);
  return c.json({ error: stopped === "not_saved" ? "I could not confirm that task was stopped. Refresh the list and try again." : "That task is not there any more. Refresh the list and try again." }, 404);
});
turnSchedulesRoutes.openapi(pauseRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const result = setTurnSchedulePaused(person.id, c.req.valid("param").id, c.req.valid("json").paused);
  return result.ok ? c.json({ ok: true as const }, 200) : c.json({ error: result.text }, 404);
});
turnSchedulesRoutes.openapi(skillRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const result = setTurnScheduleSkill(person.id, c.req.valid("param").id, c.req.valid("json").skill_id);
  return result.ok ? c.json(result.task, 200) : c.json({ error: result.text }, result.reason === "invalid" ? 400 : 404);
});
turnSchedulesRoutes.openapi(runRoute, (c) => {
  const person = c.get("person");
  if (!scheduleActor({ id: person.id, role: person.role })) return c.json(REFUSED, 403);
  const result = runTurnScheduleNow(person.id, c.req.valid("param").id);
  return result.ok ? c.json({ ok: true as const }, 200) : c.json({ error: result.text }, 404);
});
