// PERCEPT-19 (rules I2 and I4): the admin's view of what Home remembers about the things it is shown. Owner and admin only. The list names
// every thing with its facts; no fingerprint leaves the store, so a capture never travels back over the wire. Forgetting deletes the row.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { forgetAllThings, forgetThing, listThings } from "@/lib/perception/thingMemory";

export const thingMemoryRoutes = apiRouter();

const Fact = z.object({ text: z.string(), learned_at: z.string() });
const Thing = z.object({
  id: z.string(), kind: z.string(), brand: z.string().nullable(), model: z.string().nullable(), provenance: z.object({ source: z.string(), at: z.string() }),
  facts: z.array(Fact), created_at: z.string(), updated_at: z.string(), deleted_at: z.string().nullable(), hlc: z.string(),
});
const idParam = z.object({ id: z.string().min(1).max(64) });

thingMemoryRoutes.openapi(createRoute({
  method: "get", path: "/", tags: ["Thing memory"], summary: "Every thing Home remembers",
  middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ things: z.array(Thing) }) } }, description: "Names and facts, no fingerprints." }, ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only" }) },
}), (c) => c.json({ things: listThings() }, 200));

thingMemoryRoutes.openapi(createRoute({
  method: "delete", path: "/{id}", tags: ["Thing memory"], summary: "Forget one thing for good",
  middleware: [requireRole("owner", "admin")] as const, request: { params: idParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Forgotten." }, ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only", 404: "No such thing" }) },
}), (c) => (forgetThing(c.req.valid("param").id) ? c.json({ ok: true as const }, 200) : c.json({ error: "There is no such thing. Refresh the list." }, 404)));

// Also the way to remove a row that can no longer be decrypted, which the list cannot show.
thingMemoryRoutes.openapi(createRoute({
  method: "delete", path: "/", tags: ["Thing memory"], summary: "Forget every thing for good",
  middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "All forgotten." }, ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only" }) },
}), (c) => { forgetAllThings(); return c.json({ ok: true as const }, 200); });
