// CL-URGENT (continual-learning phase 3): the bot-neutral door for urgent cues, the answers and "false alarm" taps that follow, the per-kind
// controls an adult may change, and the admin log. A robot, a phone, a camera feed or a smoke detector sends a cue; Home decides and answers
// with what the sender should do (turn toward, say one line). Behind `urgent.enabled`.
import { createRoute, z } from "@hono/zod-openapi";
import { getCookie } from "hono/cookie";
import type { Context } from "hono";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth, requireRole, resolveSessionDeviceId } from "@/middleware/auth";
import { isAdultPerson, handleUrgentCue, tickUrgent, answerUrgent, adultArrived, markFalseAlarm, listUrgentEvents, setKindConfig, CueSchema } from "@/lib/urgent";
import { URGENT_KINDS } from "@/lib/urgent";
import type { AppEnv } from "@/types";

export const urgentRoutes = apiRouter();
const Body = z.record(z.string(), z.unknown());
const Fail = z.object({ error: z.string() });
const fail = (description: string) => ({ content: { "application/json": { schema: Fail } }, description });

/** A paired device (robot, phone, TV, pod) or a signed-in adult may send a cue or an answer. A child's or guest's own login may not. */
function senderOf(c: Context<AppEnv>): { deviceId: string | null } | { refuse: string } {
  const token = getCookie(c, "session");
  const deviceId = token ? resolveSessionDeviceId(token) : null;
  if (deviceId) return { deviceId };
  return isAdultPerson(c.get("person")) ? { deviceId: null } : { refuse: "Urgent cues come from a paired device or a signed-in adult. Send it from the robot, the phone or the sensor feed." };
}

urgentRoutes.openapi(createRoute({
  method: "post", path: "/cues", tags: ["Urgent"], summary: "Send an urgent cue (smoke, a child with something dangerous, a fall, crying, a stranger, self-harm, injury)",
  description: "A kind, a score from 0 to 1 and where it came from. Other fields are dropped and named in `dropped_fields`: a cue never carries words, pictures or sound. The answer lists what the sender should do (attend, speak).",
  middleware: [requireAuth] as const,
  request: { body: { required: true, content: { "application/json": { schema: Body } } } },
  responses: { 200: { content: { "application/json": { schema: Body } }, description: "The outcome: state, actions, what was interrupted." }, 400: fail("The cue is not valid."), 403: fail("Only a paired device or an adult may send cues.") },
}), async (c) => {
  const sender = senderOf(c);
  if ("refuse" in sender) return c.json({ error: sender.refuse }, 403);
  const raw = c.req.valid("json") as Record<string, unknown>;
  const parsed = CueSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: `This cue cannot be read: ${parsed.error.issues.map((i) => `${i.path.join(".") || "cue"} ${i.message}`).join("; ")}. The kind must be one of ${URGENT_KINDS.join(", ")}, and score is a number from 0 to 1.` }, 400);
  await tickUrgent();
  return c.json(await handleUrgentCue(raw, { deviceId: sender.deviceId }) as unknown as Record<string, unknown>, 200);
});

urgentRoutes.openapi(createRoute({
  method: "post", path: "/events/{id}/answer", tags: ["Urgent"], summary: "The person's answer to \"Are you okay?\"",
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string() }), body: { required: true, content: { "application/json": { schema: z.object({ answer: z.enum(["yes", "no", "none"]) }) } } } },
  responses: { 200: { content: { "application/json": { schema: Body } }, description: "The outcome." }, 403: fail("Only a paired device or an adult may answer."), 404: fail("No such event.") },
}), async (c) => {
  const sender = senderOf(c);
  if ("refuse" in sender) return c.json({ error: sender.refuse }, 403);
  const out = await answerUrgent(c.req.valid("param").id, c.req.valid("json").answer, { deviceId: sender.deviceId, adult: isAdultPerson(c.get("person")) });
  if (out === "refused") return c.json({ error: "Only the device that sent this cue, or an adult, can answer it. Ask an adult to answer from their own login." }, 403);
  return out ? c.json(out as unknown as Record<string, unknown>, 200) : c.json({ error: "That urgent event is not on record. Check the event id from the cue's answer." }, 404);
});

urgentRoutes.openapi(createRoute({
  method: "post", path: "/events/{id}/adult-arrived", tags: ["Urgent"], summary: "An adult came into the room",
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: Body } }, description: "Recorded." }, 403: fail("Only a paired device or an adult may say this."), 404: fail("No such event.") },
}), (c) => {
  const sender = senderOf(c);
  if ("refuse" in sender) return c.json({ error: sender.refuse }, 403);
  const done = adultArrived(c.req.valid("param").id, { deviceId: sender.deviceId, adult: isAdultPerson(c.get("person")) });
  if (done === "refused") return c.json({ error: "Only the device that sent this cue, or an adult, can say an adult arrived. Ask an adult to do it from their own login." }, 403);
  return done ? c.json({ ok: true }, 200) : c.json({ error: "That urgent event is not on record. Check the event id from the cue's answer." }, 404);
});

urgentRoutes.openapi(createRoute({
  method: "post", path: "/events/{id}/false-alarm", tags: ["Urgent"], summary: "Mark a notice as a false alarm (an adult)",
  middleware: [requireRole("owner", "admin", "adult")] as const,
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: Body } }, description: "Counted. Each three in one context raise its threshold by 0.1, to 0.8." }, 404: fail("No such event."), ...errorResponses({ 403: "Adults only" }) },
}), (c) => markFalseAlarm(c.req.valid("param").id) ? c.json({ ok: true }, 200) : c.json({ error: "That urgent event is not on record. Pick it from the Urgent log." }, 404));

urgentRoutes.openapi(createRoute({
  method: "put", path: "/kinds/{kind}", tags: ["Urgent"], summary: "Change what an adult may change for one kind (admin)",
  description: "`enabled` (only crying and stranger may be turned off), `level` (stranger only), `recipients` (adult ids; at least one adult stays), `threshold_raise` (0 to 0.1).",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: z.object({ kind: z.string() }), body: { required: true, content: { "application/json": { schema: z.object({ enabled: z.boolean().optional(), level: z.string().optional(), recipients: z.array(z.string()).nullable().optional(), threshold_raise: z.number().optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: Body } }, description: "The kind's settings." }, 400: fail("Not an urgent kind."), 409: fail("Refused, with why and what can be changed."), ...errorResponses({ 403: "Admin access is required" }) },
}), (c) => {
  const body = c.req.valid("json");
  const result = setKindConfig(c.req.valid("param").kind, { enabled: body.enabled, level: body.level, recipients: body.recipients, thresholdRaise: body.threshold_raise });
  return result.ok ? c.json(result.value as unknown as Record<string, unknown>, 200) : c.json({ error: result.error }, result.status);
});

urgentRoutes.openapi(createRoute({
  method: "get", path: "/events", tags: ["Urgent"], summary: "The urgent log: every event with its evidence as words and numbers (admin)",
  middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(Body) } }, description: "Newest first. Never a frame, sound or transcript." }, ...errorResponses({ 403: "Admin access is required" }) },
}), (c) => c.json(listUrgentEvents() as unknown as Record<string, unknown>[], 200));
