import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isAdultRole } from "@/lib/audience";
import { listPersonalWatches, removePersonalWatch } from "@/lib/personalWatches";

const refused = { error: "Personal watches are for adults signed in on their own profile." };
const row = z.object({ id: z.string(), source: z.enum(["mail", "calendar"]), about: z.string(), from: z.string().nullable(), status: z.string() });
const routes = apiRouter();
const list = createRoute({ method: "get", path: "/", tags: ["PersonalWatches"], summary: "List my personal watches", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(row) } }, description: "The signed-in adult's own watches." }, ...errorResponses({ 401: "Sign in", 403: "Not available" }) },
});
const stop = createRoute({ method: "post", path: "/{id}/stop", tags: ["PersonalWatches"], summary: "Stop my personal watch", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }) }, responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Stopped." }, ...errorResponses({ 401: "Sign in", 403: "Not available", 404: "No such watch" }) },
});
export const personalWatchRoutes = routes;
routes.openapi(list, (c) => { const person = c.get("person"); if (!isAdultRole(person.role)) return c.json(refused, 403); return c.json(listPersonalWatches(person.id).map(({ id, source, about, from, status }) => ({ id, source: source as "mail" | "calendar", about, from, status })), 200); });
routes.openapi(stop, (c) => { const person = c.get("person"); if (!isAdultRole(person.role)) return c.json(refused, 403); return removePersonalWatch(person.id, c.req.valid("param").id) ? c.json({ ok: true as const }, 200) : c.json({ error: "No such active watch of yours." }, 404); });
