import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isAdultRole } from "@/lib/audience";
import { answerErrand, answerTaskQuestion, cancelErrand, createErrand, canControlErrand, listErrands, pauseErrand, readableErrand, recordCallOutcome, resumeErrand, type ErrandRow } from "@/lib/errands/errand";
import { ownsErrand, createErrandGrant, listErrandGrants, revokeErrandGrant } from "@/lib/errandGrants";
import { taskDevicesFor } from "@/routes/house";
import { deviceNamesIn, TASK_DEVICE_DOWN, TASK_DEVICE_NOT_SET, TASK_DEVICE_REFUSAL } from "@/lib/errands/houseDevices";
import { LIVE_PERSONA_IDS } from "@/lib/personaIds";

export const errandRoutes = apiRouter();

const ADULTS = "Errands are for adults.";
const rowSchema = z.object({
  id: z.string(),
  goal: z.string(),
  status: z.enum(["working", "waiting", "paused", "done", "stopped", "failed"]),
  step: z.string(),
  plan: z.array(z.string()).nullable(),
  plan_progress: z.number().nullable(),
  result: z.string().nullable(),
  question: z.string().nullable(),
  choices: z.array(z.object({ title: z.string(), detail: z.string().optional(), url: z.string() })),
  link: z.string().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
  call_sheet: z.object({ phone: z.string().nullable(), tel: z.string().nullable(), hours: z.string(), script: z.string(), outcome: z.string().nullable() }).nullable(),
  companion_id: z.string().nullable(),
  /** HOME-02: "private" (its owner only), "adults" (every adult) or "family" (adults, and children may read it). */
  household: z.enum(["private", "adults", "family"]),
  /** True when the caller started it. */
  mine: z.boolean(),
  /** True when the caller may pause, resume or stop it: its creator, or an owner or admin for a household task. */
  can_control: z.boolean(),
});
const grantSchema = z.object({ id: z.string(), kind: z.literal("house_actions"), label: z.string(), scope: z.array(z.string()), uses_left: z.number(), uses_max: z.number(), expires_at: z.string(), state: z.enum(["live", "used_up", "expired", "revoked"]) });
const questionSchema = z.object({ question: z.string(), asked_at: z.string(), answer: z.string().nullable(), answered_at: z.string().nullable() });
// TASK-07: when each plan step finished (null while it has not) and every question the task asked, with its answer once given.
const detailRowSchema = rowSchema.extend({ sources: z.array(z.object({ title: z.string(), url: z.string() })), step_times: z.array(z.string().nullable()), questions: z.array(questionSchema), step_actions: z.array(z.object({ step: z.number(), line: z.string(), read_back: z.string() })), page_reads: z.array(z.object({ step: z.number(), at: z.string(), where: z.string(), refused: z.string().nullable() })), house_grants: z.array(grantSchema), updated_at: z.string() });
const webSources = (row: ErrandRow) => row.found.filter((item) => item.url.startsWith("http://") || item.url.startsWith("https://")).map((item) => ({ title: item.title, url: item.url }));
const view = (row: ErrandRow, viewerId: string) => ({ household: row.visibility, mine: row.personId === viewerId, can_control: row.personId === viewerId || canControlErrand(viewerId, row), id: row.id, goal: row.goal, status: row.status as "working", step: row.step, plan: row.planState?.steps ?? null, plan_progress: row.planState?.progress ?? null, result: row.result, question: row.question, choices: row.choices, link: row.link, error: row.error, call_sheet: row.callSheet ? { ...row.callSheet, tel: row.callSheet.phone ? `tel:${row.callSheet.phone}` : null } : null, created_at: row.createdAt, companion_id: row.companionId && LIVE_PERSONA_IDS.has(row.companionId) && row.personId === viewerId ? row.companionId : null });
const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ content: { "application/json": { schema } }, description });
const refusals = errorResponses({ 401: "Not signed in", 403: ADULTS });

errandRoutes.openapi(createRoute({
  method: "get", path: "/", tags: ["Errands"], summary: "My errands", middleware: [requireAuth] as const,
  responses: { 200: json(z.array(rowSchema), "The caller's own errands."), ...refusals },
}), (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  return context.json(listErrands(person.id).map((row) => view(row, person.id)).reverse(), 200);
});

errandRoutes.openapi(createRoute({
  method: "get", path: "/{id}", tags: ["Errands"], summary: "One of my errands", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "errand-abc123") },
  responses: { 200: json(detailRowSchema, "The caller's own errand, or one its owner shared with the household that the caller may read."), ...errorResponses({ 404: "No such errand, or not the caller's to read (an owner or admin gets the same answer for a private one: rule 6a)" }), 401: refusals[401] },
}), (context) => {
  const person = context.get("person");
  const row = readableErrand(person.id, context.req.valid("param").id);
  return row ? context.json({ ...view(row, person.id), sources: webSources(row), step_times: (row.planState?.steps ?? []).map((_, index) => row.planState?.step_done_at?.[index] ?? null), questions: row.planState?.asked ?? [], step_actions: row.planState?.acted ?? [], page_reads: (row.planState?.reads ?? []).map((item) => ({ step: item.step, at: item.at, where: item.where, refused: item.refused ?? null })), house_grants: row.personId === person.id ? listErrandGrants(person.id, row.id) : [], updated_at: row.updatedAt }, 200) : context.json({ error: "No errand like that." }, 404);
});

errandRoutes.openapi(createRoute({
  method: "post", path: "/", tags: ["Errands"], summary: "Give Home an errand", middleware: [requireAuth] as const,
  request: { body: json(z.object({ goal: z.string().trim().min(3).max(500), household: z.enum(["adults", "family"]).optional() }).strict(), "What to find out. `household` starts it for the family: every adult can see and answer it (`family`: children can read it too). Left out, it stays private to the caller.") },
  responses: { 201: json(rowSchema, "Started."), ...errorResponses({ 400: "Home can't take that on", 409: "Too many open errands", 429: "Today's limit for background work is used up. It can start again tomorrow." }), ...refusals },
}), async (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  const body = context.req.valid("json");
  const row = await createErrand(person.id, body.goal, (await import("@/lib/companionsApp")).currentCompanionId(person), body.household ?? "private");
  if (row === "refused") return context.json({ error: "Home can't take that on. Try asking for something else." }, 400);
  if (row === "full") return context.json({ error: "You already have 10 errands open. Cancel one to start another." }, 409);
  return context.json(view(row, person.id), 201);
});

errandRoutes.openapi(createRoute({
  method: "post", path: "/{id}/answer", tags: ["Errands"], summary: "Answer an errand question", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "errand-abc123"), body: json(z.union([z.object({ choice: z.number().int().min(0).max(2) }).strict(), z.object({ answer: z.string().trim().min(1).max(2000) }).strict()]), "A choice or free-text answer.") },
  responses: { 200: json(rowSchema, "Answered."), ...errorResponses({ 404: "No question waiting" }), ...refusals },
}), (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  const body = context.req.valid("json");
  const row = "answer" in body ? answerTaskQuestion(person.id, context.req.valid("param").id, body.answer) : answerErrand(person.id, context.req.valid("param").id, body.choice);
  return row ? context.json(view(row, person.id), 200) : context.json({ error: "That errand has no question waiting." }, 404);
});

errandRoutes.openapi(createRoute({
  method: "post", path: "/{id}/outcome", tags: ["Errands"], summary: "Record how the phone call went", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "errand-abc123"), body: json(z.object({ outcome: z.string().trim().max(500) }).strict(), "What happened on the call.") },
  responses: { 200: json(rowSchema, "Saved."), ...errorResponses({ 404: "No call sheet" }), ...refusals },
}), (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  const row = recordCallOutcome(person.id, context.req.valid("param").id, context.req.valid("json").outcome);
  return row ? context.json(view(row, person.id), 200) : context.json({ error: "That errand has no call sheet." }, 404);
});

for (const [action, summary, run] of [["pause", "Pause an errand", pauseErrand], ["resume", "Carry on with an errand", resumeErrand], ["cancel", "Cancel an errand", cancelErrand]] as const) {
  errandRoutes.openapi(createRoute({
    method: "post", path: `/{id}/${action}`, tags: ["Errands"], summary, middleware: [requireAuth] as const,
    request: { params: idParamSchema("id", "errand-abc123") },
    responses: { 200: json(rowSchema, "Done."), ...errorResponses({ 404: "No such errand" }), ...refusals },
  }), (context) => {
    const person = context.get("person");
    if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
    const row = run(person.id, context.req.valid("param").id);
    return row ? context.json(view(row, person.id), 200) : context.json({ error: "No errand like that to change." }, 404);
  });
}

// HOME-03: what the person lets this free-form task do on the house, given at hand-off. Default none; adults only; revocable.
errandRoutes.openapi(createRoute({
  method: "post", path: "/{id}/house-grants", tags: ["Errands"], summary: "Let a task run named home scenes, or turn named lights and switches on or off, without asking (write a device as \"device: Porch light\"; a plug you name is acted on whatever it powers)", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "errand-abc123"), body: { content: { "application/json": { schema: z.object({ scenes: z.array(z.string()).min(1).max(10), uses: z.number().int().optional(), expires_days: z.number().int().optional() }) } } } },
  responses: { 201: json(grantSchema, "The grant."), ...errorResponses({ 400: "Not a usable grant", 404: "No such errand" }), ...refusals },
}), async (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  const body = context.req.valid("json");
  if (!ownsErrand(person.id, context.req.valid("param").id)) return context.json({ error: "There is no task like that. Refresh the list and try again." }, 404);
  const wanted = deviceNamesIn(body.scenes);
  if (wanted.length > 0) {
    const listed = await taskDevicesFor(person);
    if (listed.status) return context.json({ error: listed.status === "not_configured" ? TASK_DEVICE_NOT_SET : TASK_DEVICE_DOWN }, 400);
    const refused = wanted.find((name) => !listed.devices.some((device) => device.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase()));
    if (refused) return context.json({ error: `${refused}: ${TASK_DEVICE_REFUSAL} Pick a light or switch from the list, or ask me in Chat to do that one with you.` }, 400);
  }
  const made = createErrandGrant({ person, errandId: context.req.valid("param").id, scope: body.scenes, ...(body.uses !== undefined ? { uses: body.uses } : {}), ...(body.expires_days !== undefined ? { expires_days: body.expires_days } : {}) });
  if (made.ok) return context.json(made.grant, 201);
  return context.json({ error: made.text }, made.reason === "no_errand" ? 404 : made.reason === "not_allowed" ? 403 : 400);
});

errandRoutes.openapi(createRoute({
  method: "post", path: "/house-grants/{id}/revoke", tags: ["Errands"], summary: "Take back a house grant", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "egrant-abc123") },
  responses: { 200: json(z.object({ ok: z.literal(true) }), "Stopped."), ...errorResponses({ 404: "No such live grant" }), ...refusals },
}), (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  return revokeErrandGrant(person.id, context.req.valid("param").id) ? context.json({ ok: true as const }, 200) : context.json({ error: "No live grant like that." }, 404);
});
