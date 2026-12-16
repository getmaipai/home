// PLACE-03: the admin's view of what the robots remember about places (RULES.md Place memory P6). Owner and admin only. A list names every
// place and thing; no fingerprint ever leaves the store. Forgetting deletes the rows.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { forgetAllPlaces, forgetPlace, forgetThing, listPlaces, renamePlace } from "@/lib/placeMemory";
import { forgetAllPlaceMemory, forgetPlaceMemory } from "@/lib/placeRoom";

export const placeMemoryRoutes = apiRouter();

const Guess = z.object({ statement: z.string(), confidence: z.number(), basis: z.array(z.string()), audience: z.enum(["household", "admin"]), source_urls: z.array(z.string()).optional() });
const Thing = z.object({
  id: z.string(), label: z.string(), class: z.string(), brand: z.string().nullable(), model: z.string().nullable(), color: z.string().nullable(), text: z.string().nullable(),
  guesses: z.array(Guess), stability: z.number(), times_seen: z.number(), last_seen_at: z.string(),
});
const Place = z.object({ id: z.string(), name: z.string(), views: z.number(), updated_at: z.string(), things: z.array(Thing) });
const idParam = z.object({ id: z.string().min(1).max(64) });

placeMemoryRoutes.openapi(createRoute({
  method: "get", path: "/", tags: ["Place memory"], summary: "Every place the robots remember, with what is in it",
  middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ places: z.array(Place) }) } }, description: "No fingerprints, only names and facts." }, ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only" }) },
}), (c) => c.json({ places: listPlaces() }, 200));

placeMemoryRoutes.openapi(createRoute({
  method: "put", path: "/{id}", tags: ["Place memory"], summary: "Rename a place",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: idParam, body: { content: { "application/json": { schema: z.object({ name: z.string().trim().min(1).max(80) }) } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Renamed." }, ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only", 404: "No such place" }) },
}), (c) => (renamePlace(c.req.valid("param").id, c.req.valid("json").name) ? c.json({ ok: true as const }, 200) : c.json({ error: "There is no such place. Refresh the list." }, 404)));

placeMemoryRoutes.openapi(createRoute({
  method: "delete", path: "/things/{id}", tags: ["Place memory"], summary: "Forget one thing in a place",
  middleware: [requireRole("owner", "admin")] as const, request: { params: idParam },
  responses: { 204: { description: "Forgotten." }, ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only", 404: "No such thing" }) },
}), (c) => (forgetThing(c.req.valid("param").id) ? c.body(null, 204) : c.json({ error: "There is no such thing. Refresh the list." }, 404)));

placeMemoryRoutes.openapi(createRoute({
  method: "delete", path: "/{id}", tags: ["Place memory"], summary: "Forget one place and everything in it",
  middleware: [requireRole("owner", "admin")] as const, request: { params: idParam },
  responses: { 204: { description: "Forgotten." }, ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only", 404: "No such place" }) },
}), (c) => {
  // PLACE-04: a forgotten place leaves no robot pointing at it in memory.
  const id = c.req.valid("param").id;
  if (!forgetPlace(id)) return c.json({ error: "There is no such place. Refresh the list." }, 404);
  forgetPlaceMemory(id);
  return c.body(null, 204);
});

placeMemoryRoutes.openapi(createRoute({
  method: "delete", path: "/", tags: ["Place memory"], summary: "Forget every place",
  middleware: [requireRole("owner", "admin")] as const,
  responses: { 204: { description: "Everything forgotten." }, ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only" }) },
}), (c) => {
  forgetAllPlaces();
  forgetAllPlaceMemory();
  return c.body(null, 204);
});
