import { createRoute, z } from "@hono/zod-openapi";
import { muteSenderFromAlert, muteThreadFromAlert } from "@/lib/accounts/muteFromAlert";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { listPending, listHistory, markRead, dismiss, dismissMany } from "@/lib/notifications";

export const notificationsRoutes = apiRouter();

const NotificationSchema = z.object({
  id: z.string(),
  typeId: z.string(),
  level: z.enum(["immediate", "time_sensitive", "passive"]),
  text: z.string(),
  values: z.record(z.string(), z.string()).nullable(),
  channels: z.array(z.enum(["in_app", "telegram", "bark", "robot"])),
  createdAt: z.string(),
  readAt: z.string().nullable(),
  dismissedAt: z.string().nullable(),
  subjectTurnId: z.string().nullable(),
  subjectJobId: z.string().nullable().optional(),
  memoryIds: z.array(z.string()).nullable(),
  toast: z.boolean(),
});

const IdParamSchema = idParamSchema("id", "notif-a1b2c3");

// A person's own pending list only - never another household member's,
// even for an owner/admin: unlike commands/plugins (household-wide by
// design), a notification is inherently personal (getmaipai/.github/docs/
// NOTIFICATIONS.md: "to the person"), so there is no admin-sees-all view
// here at all, the same posture lib/scheduler.ts's own listJobs() takes
// for a non-admin's jobs.
const listPendingRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Notifications"],
  summary: "The signed-in person's own pending (not dismissed) notifications",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(NotificationSchema) } }, description: "Pending notifications, newest first." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
notificationsRoutes.openapi(listPendingRoute, (c) => c.json(listPending(c.get("person")), 200));

const listHistoryRoute = createRoute({
  method: "get",
  path: "/history",
  tags: ["Notifications"],
  summary: "The signed-in person's full notification history, dismissed or not",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(NotificationSchema) } }, description: "Every delivery, newest first." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
notificationsRoutes.openapi(listHistoryRoute, (c) => c.json(listHistory(c.get("person")), 200));

const readRoute = createRoute({
  method: "post",
  path: "/{id}/read",
  tags: ["Notifications"],
  summary: "Mark one of the signed-in person's own notifications read",
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: { content: { "application/json": { schema: NotificationSchema } }, description: "Marked read." },
    ...errorResponses({ 401: "Not signed in", 403: "Not this person's notification", 404: "No such notification" }),
  },
});
notificationsRoutes.openapi(readRoute, (c) => {
  const result = markRead(c.get("person"), c.req.valid("param").id);
  if (!result.ok) {
    return result.status === 403 ? c.json({ error: result.error }, 403) : c.json({ error: result.error }, 404);
  }
  return c.json(result.value, 200);
});

const dismissRoute = createRoute({
  method: "post",
  path: "/{id}/dismiss",
  tags: ["Notifications"],
  summary: "Dismiss one of the signed-in person's own notifications",
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ id: z.string() }) } }, description: "Dismissed." },
    ...errorResponses({ 401: "Not signed in", 403: "Not this person's notification", 404: "No such notification" }),
  },
});
notificationsRoutes.openapi(dismissRoute, (c) => {
  const result = dismiss(c.get("person"), c.req.valid("param").id);
  if (!result.ok) {
    return result.status === 403 ? c.json({ error: result.error }, 403) : c.json({ error: result.error }, 404);
  }
  return c.json(result.value, 200);
});

const muteSenderRoute = createRoute({
  method: "post",
  path: "/{id}/mute-sender",
  tags: ["Notifications"],
  summary: "Mute the sender of one of the signed-in person's own reply alerts",
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Muted." },
    ...errorResponses({ 400: "Cannot mute from this alert", 401: "Not signed in", 404: "No such alert of yours" }),
  },
});
notificationsRoutes.openapi(muteSenderRoute, (c) => {
  const result = muteSenderFromAlert(c.get("person"), c.req.valid("param").id);
  if (result.ok) return c.json({ ok: true as const }, 200);
  return result.status === 404 ? c.json({ error: result.error }, 404) : c.json({ error: result.error }, 400);
});

const muteThreadRoute = createRoute({
  method: "post",
  path: "/{id}/mute-thread",
  tags: ["Notifications"],
  summary: "Mute the conversation of one of the signed-in person's own reply alerts",
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Muted." },
    ...errorResponses({ 400: "Cannot mute from this alert", 401: "Not signed in", 404: "No such alert of yours" }),
  },
});
notificationsRoutes.openapi(muteThreadRoute, (c) => {
  const result = muteThreadFromAlert(c.get("person"), c.req.valid("param").id);
  if (result.ok) return c.json({ ok: true as const }, 200);
  return result.status === 404 ? c.json({ error: result.error }, 404) : c.json({ error: result.error }, 400);
});

// Lane 15 (Jesse's ask from live use): the bell popover's "Dismiss all",
// and the history page's own "Clear all"/"Dismiss selected" - one real
// route instead of a client-side loop over the per-item route above,
// which stays for a single dismiss. Additive: nothing existing changes
// shape. Adults and children alike may call this (a person's own
// notifications only, the same posture every route in this file
// already holds - there is no household-wide or admin variant of
// dismissing).
const DismissManyBodySchema = z.union([
  z.object({ ids: z.array(z.string()).min(1) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

const dismissManyRoute = createRoute({
  method: "post",
  path: "/dismiss",
  tags: ["Notifications"],
  summary: "Dismiss several, or all pending, of the signed-in person's own notifications in one call",
  middleware: [requireAuth] as const,
  request: {
    body: { content: { "application/json": { schema: DismissManyBodySchema } } },
  },
  responses: {
    200: { content: { "application/json": { schema: z.object({ count: z.number() }) } }, description: "Dismissed - count of notifications actually changed (already-dismissed ids and ids not belonging to this person are excluded, not errored)." },
    ...errorResponses({ 400: "Body must be { ids: string[] } (non-empty) or { all: true }", 401: "Not signed in", 500: "dismissMany() failed unexpectedly" }),
  },
});
notificationsRoutes.openapi(dismissManyRoute, (c) => {
  const result = dismissMany(c.get("person"), c.req.valid("json"));
  // dismissMany() never actually returns ok: false today (its own S is
  // `never`) - checked anyway, and a real structured 500 rather than an
  // uncaught throw, so a future change that gives it a real error case
  // (a row-count cap, a household-pause check) doesn't silently swap
  // this one route's own error shape for Hono's bare default response -
  // every sibling route in this file already returns a real
  // {error: string} body on failure, never a thrown Error.
  if (!result.ok) return c.json({ error: result.error }, 500);
  return c.json(result.value, 200);
});
