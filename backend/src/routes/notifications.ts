import { createRoute, z } from "@hono/zod-openapi";
import { muteSenderFromAlert, muteThreadFromAlert } from "@/lib/accounts/muteFromAlert";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { muteFollowThroughItem, turnOffFollowThrough } from "@/lib/memoryFollowThrough";
import { listPending, listHistory, markRead, dismiss, dismissMany } from "@/lib/notifications";
import { closedPushPublicKey, saveClosedPushDevice, removeClosedPushDevice, noteClosedPushPresence } from "@/lib/closedBrowserPush";
import { isAdultRole } from "@/lib/audience";
import { markWaitingSeen, waitingFor } from "@/lib/closedPushWaiting";
import { pushHostAllowed } from "@/lib/pushHostAllowed";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { webPushDevices } from "@/db/schema";

export const notificationsRoutes = apiRouter();

const PushBody = z.object({ deviceId: z.string().min(8).max(120), endpoint: z.string().url().max(4096).nullable(), expiresAt: z.string().datetime().nullable().optional() }).strict();
const pushKeyRoute = createRoute({ method: "get", path: "/closed-push/key", tags: ["Notifications"], summary: "Get the household Web Push public key", middleware: [requireAuth] as const, responses: { 200: { content: { "application/json": { schema: z.object({ publicKey: z.string() }) } }, description: "Public key is available to adults only." }, ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
notificationsRoutes.openapi(pushKeyRoute, (c) => {
  if (!isAdultRole(c.get("person").role)) return c.json({ error: "Closed browser alerts are available to adults only." }, 403);
  return c.json({ publicKey: closedPushPublicKey() }, 200);
});
const pushStatusRoute = createRoute({ method: "get", path: "/closed-push/device/{deviceId}", tags: ["Notifications"], summary: "Read this device's closed browser alert state", middleware: [requireAuth] as const, request: { params: idParamSchema("deviceId", "device-12345678") }, responses: { 200: { content: { "application/json": { schema: z.object({ enabled: z.boolean() }) } }, description: "Device opt-in state." }, ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
notificationsRoutes.openapi(pushStatusRoute, (c) => {
  const person = c.get("person");
  if (!isAdultRole(person.role)) return c.json({ error: "Closed browser alerts are available to adults only." }, 403);
  const row = db.select({ id: webPushDevices.id }).from(webPushDevices).where(and(eq(webPushDevices.personId, person.id), eq(webPushDevices.deviceId, c.req.valid("param").deviceId))).get();
  return c.json({ enabled: Boolean(row) }, 200);
});
const presenceRoute = createRoute({ method: "post", path: "/closed-push/presence", tags: ["Notifications"], summary: "Record that an authenticated Home page is open", middleware: [requireAuth] as const, responses: { 204: { description: "Presence recorded." }, ...errorResponses({ 401: "Not signed in" }) } });
notificationsRoutes.openapi(presenceRoute, (c) => { noteClosedPushPresence(c.get("person").id); return c.body(null, 204); });
const pushDeviceRoute = createRoute({ method: "put", path: "/closed-push/device", tags: ["Notifications"], summary: "Opt this browser into message-free closed browser alerts", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: PushBody } } } }, responses: { 200: { content: { "application/json": { schema: z.object({ enabled: z.boolean() }) } }, description: "Device opt-in state saved." }, ...errorResponses({ 400: "Invalid endpoint", 401: "Not signed in", 403: "Adults only" }) } });
notificationsRoutes.openapi(pushDeviceRoute, (c) => {
  const person = c.get("person");
  if (!isAdultRole(person.role)) return c.json({ error: "Closed browser alerts are available to adults only." }, 403);
  const body = c.req.valid("json");
  if (body.endpoint === null) removeClosedPushDevice(person.id, body.deviceId);
  else if (!pushHostAllowed(body.endpoint)) return c.json({ error: "That browser push service is not supported." }, 400);
  else saveClosedPushDevice(person.id, body.deviceId, body.endpoint, body.expiresAt ?? null);
  return c.json({ enabled: body.endpoint !== null }, 200);
});

// CODE-NOTIFY-02: the phone's follow-up to the empty push. Own coding alerts of the last 10 minutes only, never cached, never logged
// (lib/perfWatch.ts skips this path), age and Code gates rechecked on every call. No question text, command, file, repository or branch.
const WaitingItemSchema = z.object({ id: z.string(), kind: z.enum(["question", "approval", "review", "done", "failed"]), title: z.string(), url: z.string() });
const waitingRoute = createRoute({ method: "get", path: "/closed-push/waiting", tags: ["Notifications"], summary: "What coding alerts this person's closed phone has not shown yet", middleware: [requireAuth] as const, responses: { 200: { content: { "application/json": { schema: z.object({ items: z.array(WaitingItemSchema).max(3) }) } }, description: "Up to three unseen alerts; empty for anyone the gates do not admit." }, ...errorResponses({ 401: "Not signed in" }) } });
notificationsRoutes.openapi(waitingRoute, (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ items: waitingFor(c.get("person")) }, 200);
});
const seenRoute = createRoute({ method: "post", path: "/closed-push/seen", tags: ["Notifications"], summary: "Mark the named coding alerts this person's phone showed as seen", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: z.object({ ids: z.array(z.string().min(1).max(80)).max(20) }).strict() } } } }, responses: { 204: { description: "Marked seen." }, ...errorResponses({ 400: "The body must be { ids: string[] }", 401: "Not signed in" }) } });
notificationsRoutes.openapi(seenRoute, (c) => {
  c.header("Cache-Control", "no-store");
  markWaitingSeen(c.get("person"), c.req.valid("json").ids);
  return c.body(null, 204);
});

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
  actions: z.array(z.enum(["follow_through_off", "follow_through_mute"])).optional(),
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

const followThroughOffRoute = createRoute({
  method: "post",
  path: "/follow-through/off",
  tags: ["Notifications"],
  summary: "Turn off the gentle follow-up notices for the signed-in person",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ enabled: z.literal(false) }) } }, description: "Switched off." }, ...errorResponses({ 401: "Not signed in" }) },
});
notificationsRoutes.openapi(followThroughOffRoute, (c) => { turnOffFollowThrough(c.get("person")); return c.json({ enabled: false as const }, 200); });

const followThroughMuteRoute = createRoute({
  method: "post",
  path: "/{id}/follow-through/mute",
  tags: ["Notifications"],
  summary: "Stop asking about the thing one of the signed-in person's own follow-up notices was about",
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Muted." },
    ...errorResponses({ 400: "Cannot mute from this notice", 401: "Not signed in", 404: "No such notice of yours" }),
  },
});
notificationsRoutes.openapi(followThroughMuteRoute, (c) => {
  const result = muteFollowThroughItem(c.get("person"), c.req.valid("param").id);
  if (result.ok) return c.json({ ok: true as const }, 200);
  return result.status === 404 ? c.json({ error: result.error }, 404) : c.json({ error: result.error }, 400);
});
