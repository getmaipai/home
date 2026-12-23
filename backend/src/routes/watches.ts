import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { draftWatch } from "@/lib/watchDraft";

const draft = z.object({ title: z.string(), what_to_check: z.string(), source: z.enum(["mail", "calendar"]).nullable(), about: z.string(), from: z.string().nullable(), every_hours: z.number(), daily_cap: z.number(), unsupported_reason: z.string().nullable() });
const routes = apiRouter();
const draftRoute = createRoute({ method: "post", path: "/draft", tags: ["PersonalWatches"], summary: "Turn a sentence into a watch draft (writes nothing)", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: z.object({ text: z.string() }) } } } },
  responses: { 200: { content: { "application/json": { schema: draft } }, description: "The draft to review. `unsupported_reason` is set when Home has no way to read what the sentence names." }, ...errorResponses({ 400: "No sentence", 401: "Sign in", 403: "Not available", 422: "The sentence could not be read", 503: "The model is not reachable" }) },
});
export const watchRoutes = routes;
routes.openapi(draftRoute, async (c) => {
  const result = await draftWatch(c.req.valid("json").text, c.get("person"));
  return result.ok ? c.json(result.draft, 200) : c.json({ error: result.error }, result.status);
});
