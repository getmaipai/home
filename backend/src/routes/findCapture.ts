import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { armFindCapture } from "@/lib/findCapture";
export const findCaptureRoutes = apiRouter();
const route = createRoute({ method: "post", path: "/arm", tags: ["Find capture"], summary: "Arm private find sweep capture", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: z.object({ minutes: z.number().int().min(1).max(30) }) } } } }, responses: { 200: { content: { "application/json": { schema: z.object({ armed_until: z.number() }) } }, description: "Capture is armed for at most 30 minutes." }, ...errorResponses({ 401: "Sign in first", 403: "Admin only" }) } });
findCaptureRoutes.openapi(route, (c) => { const person = c.get("person"); if (person.role !== "owner" && person.role !== "admin") return c.json({ error: "Admin only" }, 403); return c.json({ armed_until: armFindCapture(c.req.valid("json").minutes) }, 200); });
