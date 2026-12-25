// CODE-09 usage ring: GET /api/code/storage, how much of the caller's own storage cap their coding workspaces hold (additive, read only). It answers for the
// signed-in adult who may use Code and for nobody else: a minor gets the same refusal a minor gets everywhere in Code, and no one reads another person's figure.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { audienceBand } from "@/lib/audience";
import { codingSessionRefusal } from "@/lib/codingSessions";
import { personStorageUse } from "@/lib/codingImport";

export const codeStorageRoutes = apiRouter();

const storageR = createRoute({
  method: "get", path: "/", tags: ["Code"], summary: "How much of the caller's storage cap their coding workspaces hold", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ held_bytes: z.number().int().min(0), cap_bytes: z.number().int().positive() }) } }, description: "Bytes held and the cap, for the signed-in person only." }, ...errorResponses({ 401: "Not signed in", 403: "Coding is not available to this person" }) },
});
codeStorageRoutes.openapi(storageR, async (c) => {
  const person = c.get("person");
  const refusal = codingSessionRefusal(person) ?? (audienceBand(person) === "adult" ? null : "Coding is not allowed for you. Ask an admin to check your Coding access in Settings.");
  if (refusal) return c.json({ error: refusal }, 403);
  return c.json(await personStorageUse(person.id), 200);
});
