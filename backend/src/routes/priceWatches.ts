import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isAdultRole } from "@/lib/audience";
import { checkWatch, confirmWatch, createWatch, listWatches, removeWatch, setWatchPaused, type WatchRow } from "@/lib/priceWatch/watch";
import { LIVE_PERSONA_IDS } from "@/lib/personaIds";

export const priceWatchRoutes = apiRouter();

const ADULTS = "Price watches are for adults.";
const rowSchema = z.object({
  id: z.string(),
  url: z.string(),
  label: z.string().nullable(),
  below: z.number(),
  currency: z.string().nullable(),
  status: z.enum(["confirming", "watching", "reached", "stuck"]),
  paused: z.boolean(),
  price: z.number().nullable(),
  checked_at: z.string().nullable(),
  error: z.string().nullable(),
  companion_id: z.string().nullable(),
});
const view = (row: WatchRow) => {
  const last = row.observations.at(-1);
  const price = [...row.observations].reverse().find((seen) => seen.price !== undefined)?.price;
  return { id: row.id, url: row.url, label: row.label, below: row.below, currency: row.currency, status: row.status as "watching", paused: row.pausedAt !== null, price: price ?? null, checked_at: last?.at ?? null, error: last?.error ?? null, companion_id: row.companionId && LIVE_PERSONA_IDS.has(row.companionId) ? row.companionId : null };
};
const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ content: { "application/json": { schema } }, description });
const refusals = errorResponses({ 401: "Not signed in", 403: ADULTS });

priceWatchRoutes.openapi(createRoute({
  method: "post", path: "/{id}/pause", tags: ["Price watches"], summary: "Pause or resume my price watch", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "pwatch-abc123"), body: json(z.object({ paused: z.boolean() }), "Pause or resume the watch.") },
  responses: { 200: json(z.object({ ok: z.literal(true) }), "Updated."), ...errorResponses({ 404: "No watch of yours" }), ...refusals },
}), (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  return setWatchPaused(person.id, context.req.valid("param").id, context.req.valid("json").paused) ? context.json({ ok: true as const }, 200) : context.json({ error: "That watch is not there. Refresh the list and try again." }, 404);
});

priceWatchRoutes.openapi(createRoute({
  method: "post", path: "/{id}/run", tags: ["Price watches"], summary: "Check my price watch now", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "pwatch-abc123") },
  responses: { 200: json(rowSchema, "Checked."), ...errorResponses({ 404: "No watch of yours", 409: "The watch is paused" }), ...refusals },
}), async (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  const row = listWatches(person.id).find((item) => item.id === context.req.valid("param").id);
  if (!row) return context.json({ error: "That watch is not there. Refresh the list and try again." }, 404);
  if (row.pausedAt !== null) return context.json({ error: "That watch is paused. Resume it, then try again." }, 409);
  return context.json(view(await checkWatch(row)), 200);
});

priceWatchRoutes.openapi(createRoute({
  method: "get", path: "/", tags: ["Price watches"], summary: "My price watches", middleware: [requireAuth] as const,
  responses: { 200: json(z.array(rowSchema), "The caller's own watches."), ...refusals },
}), (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  return context.json(listWatches(person.id).map(view), 200);
});

priceWatchRoutes.openapi(createRoute({
  method: "post", path: "/", tags: ["Price watches"], summary: "Watch the price on a page", middleware: [requireAuth] as const,
  request: { body: json(z.object({ url: z.string().url().max(2048).refine((u) => u.startsWith("https://"), "Use an https address."), below: z.number().positive(), label: z.string().min(1).max(120).optional() }).strict(), "The page and the price to wait for.") },
  responses: { 201: json(rowSchema, "The watch, with the first price read for the person to confirm."), ...errorResponses({ 400: "Invalid watch", 409: "Too many watches" }), ...refusals },
}), async (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  const row = await createWatch(person.id, context.req.valid("json"), undefined, (await import("@/lib/companionsApp")).currentCompanionId(person));
  if (row === "refused") return context.json({ error: ADULTS }, 403);
  if (row === "full") return context.json({ error: "You're already watching 20 prices. Remove one to add another." }, 409);
  return context.json(view(row), 201);
});

priceWatchRoutes.openapi(createRoute({
  method: "post", path: "/{id}/confirm", tags: ["Price watches"], summary: "The price read is the right one", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "pwatch-abc123") },
  responses: { 200: json(rowSchema, "Now watching."), ...errorResponses({ 404: "No watch waiting for a confirmation" }), ...refusals },
}), async (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  const row = await confirmWatch(person.id, context.req.valid("param").id);
  return row ? context.json(view(row), 200) : context.json({ error: "That watch has nothing to confirm." }, 404);
});

priceWatchRoutes.openapi(createRoute({
  method: "delete", path: "/{id}", tags: ["Price watches"], summary: "Stop watching a price", middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "pwatch-abc123") },
  responses: { 200: json(z.object({ ok: z.boolean() }), "Removed."), ...errorResponses({ 404: "No such watch" }), 401: refusals[401] },
}), (context) => removeWatch(context.get("person").id, context.req.valid("param").id) ? context.json({ ok: true }, 200) : context.json({ error: "No such watch." }, 404));
