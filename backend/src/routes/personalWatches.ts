import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isAdultRole } from "@/lib/audience";
import { addPersonalWatch, lastNoticeAt, listPersonalWatches, pausePersonalWatch, removePersonalWatch, updatePersonalWatch } from "@/lib/personalWatches";
import { LIVE_PERSONA_IDS } from "@/lib/personaIds";
import { watchFields } from "@/lib/watchDraft";

const refused = { error: "Personal watches are for adults signed in on their own profile." };
const row = z.object({ id: z.string(), source: z.enum(["mail", "calendar"]), about: z.string(), from: z.string().nullable(), status: z.string(), title: z.string(), what_to_check: z.string(), every_hours: z.number(), daily_cap: z.number(), last_checked_at: z.string().nullable(), last_notice_at: z.string().nullable(), companion_id: z.string().nullable() });
type Row = ReturnType<typeof listPersonalWatches>[number];
/** A watch made before it had words of its own reads from its keyword and sender. */
const sentence = (r: Row) => r.whatToCheck ?? (r.source === "calendar" ? `Calendar events about ${r.about}.` : `Mail${r.from ? ` from ${r.from}` : ""} about ${r.about}.`);
const view = (r: Row) => ({ id: r.id, source: r.source as "mail" | "calendar", about: r.about, from: r.from, status: r.status, title: r.title ?? r.about, what_to_check: sentence(r), every_hours: r.everyHours, daily_cap: r.dailyCap, last_checked_at: r.lastCheckedAt, last_notice_at: lastNoticeAt(r), companion_id: r.companionId && LIVE_PERSONA_IDS.has(r.companionId) ? r.companionId : null });
const createBody = watchFields.extend({ unsupported_reason: z.null().optional() });
const editBody = z.object({ title: z.string().trim().min(1).max(80), what_to_check: z.string().trim().min(1).max(300), about: z.string().trim().min(1).max(200), from: z.string().trim().max(120).nullable(), every_hours: z.number().int().min(1).max(24), daily_cap: z.number().int().min(1).max(10) }).partial();
const routes = apiRouter();
const list = createRoute({ method: "get", path: "/", tags: ["PersonalWatches"], summary: "List my personal watches", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(row) } }, description: "The signed-in adult's own watches." }, ...errorResponses({ 401: "Sign in", 403: "Not available" }) },
});
const stop = createRoute({ method: "post", path: "/{id}/stop", tags: ["PersonalWatches"], summary: "Stop my personal watch", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }) }, responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Stopped." }, ...errorResponses({ 401: "Sign in", 403: "Not available", 404: "No such watch" }) },
});
const create = createRoute({ method: "post", path: "/", tags: ["PersonalWatches"], summary: "Create my personal watch from a reviewed draft", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: createBody } } } }, responses: { 200: { content: { "application/json": { schema: z.object({ id: z.string() }) } }, description: "Created." }, ...errorResponses({ 400: "The draft is not valid", 401: "Sign in", 403: "Not available" }) },
});
const edit = createRoute({ method: "patch", path: "/{id}", tags: ["PersonalWatches"], summary: "Edit my personal watch", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }), body: { content: { "application/json": { schema: editBody } } } }, responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Changed." }, ...errorResponses({ 400: "Nothing valid to change", 401: "Sign in", 403: "Not available", 404: "No such watch" }) },
});
const pause = createRoute({ method: "post", path: "/{id}/pause", tags: ["PersonalWatches"], summary: "Pause or resume my personal watch", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }), body: { content: { "application/json": { schema: z.object({ paused: z.boolean() }) } } } }, responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Done." }, ...errorResponses({ 400: "Invalid", 401: "Sign in", 403: "Not available", 404: "No such watch" }) },
});
export const personalWatchRoutes = routes;
routes.openapi(create, async (c) => {
  const person = c.get("person"); if (!isAdultRole(person.role)) return c.json(refused, 403);
  const body = c.req.valid("json");
  const id = addPersonalWatch(person.id, { source: body.source, about: body.about, from: body.from, title: body.title, whatToCheck: body.what_to_check, everyHours: body.every_hours, dailyCap: body.daily_cap, companionId: (await import("@/lib/companionsApp")).currentCompanionId(person) });
  return id ? c.json({ id }, 200) : c.json({ error: "That watch could not be saved. Check the fields and try again." }, 400);
});
routes.openapi(edit, (c) => {
  const person = c.get("person"); if (!isAdultRole(person.role)) return c.json(refused, 403);
  const body = c.req.valid("json");
  const changed = updatePersonalWatch(person.id, c.req.valid("param").id, { title: body.title, whatToCheck: body.what_to_check, about: body.about, from: body.from, everyHours: body.every_hours, dailyCap: body.daily_cap });
  return changed ? c.json({ ok: true as const }, 200) : c.json({ error: "No such watch of yours, or nothing to change." }, 404);
});
routes.openapi(pause, (c) => {
  const person = c.get("person"); if (!isAdultRole(person.role)) return c.json(refused, 403);
  return pausePersonalWatch(person.id, c.req.valid("param").id, c.req.valid("json").paused) ? c.json({ ok: true as const }, 200) : c.json({ error: "No such watch of yours." }, 404);
});
routes.openapi(list, (c) => { const person = c.get("person"); if (!isAdultRole(person.role)) return c.json(refused, 403); return c.json(listPersonalWatches(person.id).map(view), 200); });
routes.openapi(stop, (c) => { const person = c.get("person"); if (!isAdultRole(person.role)) return c.json(refused, 403); return removePersonalWatch(person.id, c.req.valid("param").id) ? c.json({ ok: true as const }, 200) : c.json({ error: "No such active watch of yours." }, 404); });
