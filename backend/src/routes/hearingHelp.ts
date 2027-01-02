// What a bot's page shows about hearing help: whether Home is separating voices for it now, why, and whether the last line used it.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { hearingHelpPage } from "@/lib/hearingHelp";
import { findRobot, ROBOT_NOT_FOUND } from "@/routes/robotStatus";

export const hearingHelpRoutes = apiRouter();

const route = createRoute({
  method: "get", path: "/{id}/hearing-help", tags: ["Devices"], summary: "Whether a robot's hearing help is on, and why (admin)",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: z.object({ id: z.string().min(1).max(128) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ on: z.boolean(), reason: z.enum(["talk_share", "screen", "two_signs", "quiet", "ambient"]), used_last_turn: z.boolean() }) } }, description: "The decision now, and whether the last line used the separated words. Held in memory only." }, ...errorResponses({ 403: "Admin access is required", 404: "Robot not found" }) },
});
hearingHelpRoutes.openapi(route, (c) => {
  const device = findRobot(c.req.valid("param").id);
  if (!device) return c.json({ error: ROBOT_NOT_FOUND }, 404);
  return c.json(hearingHelpPage(device.id, device.personId), 200);
});
