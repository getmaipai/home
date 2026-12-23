// PROACT-06: "What it told you today" for one robot, and "Do not tell me about this again" (owners and admins).
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { findRobot, ROBOT_NOT_FOUND } from "@/routes/robotStatus";
import { dismissItem, toldToday } from "@/lib/proactive/ledger";

export const proactiveRoutes = apiRouter();

const item = z.object({ fingerprint: z.string(), at: z.string(), label: z.string(), tier: z.number().int(), telling: z.enum(["first", "update", "follow_up", "ended"]), heard: z.boolean(), acknowledged: z.boolean(), dismissed: z.boolean() });
const params = z.object({ id: z.string().min(1).max(128) });

const listRoute = createRoute({
  method: "get", path: "/{id}/proactive", tags: ["Devices"], summary: "What a robot said first in the last day (admin)",
  middleware: [requireRole("owner", "admin")] as const, request: { params },
  responses: { 200: { content: { "application/json": { schema: z.object({ items: z.array(item) }) } }, description: "What it told you today, newest first. Only the short label of each item, never the spoken words." }, ...errorResponses({ 403: "Admin access is required", 404: "Robot not found" }) },
});
proactiveRoutes.openapi(listRoute, (c) => {
  const device = findRobot(c.req.valid("param").id);
  if (!device) return c.json({ error: ROBOT_NOT_FOUND }, 404);
  const items = toldToday([device.id]).map((row) => ({ fingerprint: row.fingerprint, at: row.saidAt, label: row.label, tier: row.tier, telling: row.telling as "first" | "update" | "follow_up" | "ended", heard: row.heard, acknowledged: !!row.acknowledgedAt, dismissed: !!row.dismissedAt }));
  return c.json({ items }, 200);
});

const dismissRoute = createRoute({
  method: "post", path: "/{id}/proactive/dismiss", tags: ["Devices"], summary: "Stop telling the household about one item until it gets worse (admin)",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params, body: { content: { "application/json": { schema: z.object({ fingerprint: z.string().min(1).max(200) }) } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ ended: z.number().int() }) } }, description: "How many tellings were closed." }, ...errorResponses({ 403: "Admin access is required", 404: "Robot not found" }) },
});
proactiveRoutes.openapi(dismissRoute, (c) => {
  const device = findRobot(c.req.valid("param").id);
  if (!device) return c.json({ error: ROBOT_NOT_FOUND }, 404);
  return c.json({ ended: dismissItem(c.req.valid("json").fingerprint) }, 200);
});
