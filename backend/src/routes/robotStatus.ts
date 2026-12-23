// ROBOT-HIST-01: a robot's status now and its stored history, for owners and admins (docs/dev/robot-status-history.md).
// The same two views are served to a diagnostics key under /api/operator/diagnose/robots (routes/operator.ts).
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { getDeviceById, listDevicesByKind, type Device } from "@/lib/devices";
import { ROBOT_HISTORY_KEEP_DAYS, ROBOT_HISTORY_MAX_ROWS, robotDaily, robotHistory, robotStatus } from "@/lib/robotStatusHistory";

export const robotStatusRoutes = apiRouter();

const reading = {
  online: z.boolean(),
  power: z.object({ state: z.enum(["plugged", "battery", "low", "unknown"]).nullable(), volts: z.number().nullable(), low: z.boolean().nullable(), critical: z.boolean().nullable(), battery_level: z.number().nullable() }),
  health: z.object({ state: z.enum(["ok", "warn", "failed", "unknown"]).nullable(), note: z.string().nullable() }),
  activity: z.string().nullable(), agent_version: z.string().nullable(), firmware_version: z.string().nullable(),
  posture: z.enum(["upright", "tilted", "on_side", "held", "falling"]).nullable(), docked: z.boolean().nullable(), signal: z.enum(["strong", "medium", "weak"]).nullable(),
};
const statusShape = z.object({ device_id: z.string(), name: z.string(), last_seen: z.string().nullable(), offline_since: z.string().nullable(), offline_reason: z.string().nullable(), reason_hint: z.string().nullable(), ...reading });
const entryShape = z.object({ at: z.string(), kind: z.enum(["online", "offline", "change", "sample"]), reason: z.string().nullable(), ...reading });
const dayShape = z.object({ day: z.string(), min_battery: z.number().nullable(), max_battery: z.number().nullable(), online_minutes: z.number().int(), incidents: z.number().int() });
const historyShape = z.object({ device_id: z.string(), name: z.string(), keep_days: z.number().int(), entries: z.array(entryShape), days: z.array(dayShape).optional() });

/** A robot by its id or, for a person typing, by its name (any letter case). Null when there is none, or the name fits more than one. */
export function findRobot(idOrName: string): Device | null {
  const byId = getDeviceById(idOrName);
  if (byId) return byId.kind === "robot" ? byId : null;
  const wanted = idOrName.trim().toLowerCase();
  const named = listDevicesByKind("robot").filter((device) => device.name.trim().toLowerCase() === wanted);
  return named.length === 1 ? named[0]! : null;
}

export const ROBOT_NOT_FOUND = "That robot could not be found. Use its name as Settings shows it, or its device id.";
export const BAD_SINCE = "Send since as a time, for example ?since=2026-12-22T00:00:00Z.";
export const badLimit = `Send limit as a whole number from 1 to ${ROBOT_HISTORY_MAX_ROWS}, for example ?limit=50.`;

/** The history answer for a robot, or the message that says what was wrong with the question. */
export function historyAnswer(device: Device, since: string | undefined, limit: string | undefined, days?: string): { ok: true; body: z.infer<typeof historyShape> } | { ok: false; error: string } {
  if (since !== undefined && !Number.isFinite(Date.parse(since))) return { ok: false, error: BAD_SINCE };
  const count = limit === undefined ? undefined : Number(limit);
  if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > ROBOT_HISTORY_MAX_ROWS)) return { ok: false, error: badLimit };
  return { ok: true, body: { device_id: device.id, name: device.name, keep_days: ROBOT_HISTORY_KEEP_DAYS, entries: robotHistory(device.id, { since, limit: count }),
    // The daily rollups (kept a year) only when asked for with ?days=1.
    ...(days === "1" ? { days: robotDaily(device.id) } : {}) } };
}

const params = z.object({ id: z.string().min(1).max(128) });
const statusRoute = createRoute({
  method: "get", path: "/{id}/status", tags: ["Devices"], summary: "A robot's status now, or its last known state when it is offline (admin)",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params },
  responses: { 200: { content: { "application/json": { schema: statusShape } }, description: "The robot's status, with when it was last seen and a reason hint when it is offline." }, ...errorResponses({ 403: "Admin access is required", 404: "Robot not found" }) },
});
robotStatusRoutes.openapi(statusRoute, (c) => {
  const device = findRobot(c.req.valid("param").id);
  if (!device) return c.json({ error: ROBOT_NOT_FOUND }, 404);
  return c.json(robotStatus(device.id, device.name), 200);
});

const historyRoute = createRoute({
  method: "get", path: "/{id}/history", tags: ["Devices"], summary: "A robot's stored status history, oldest first (admin)",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params, query: z.object({ since: z.string().max(64).optional(), limit: z.string().max(8).optional(), days: z.string().max(1).optional() }) },
  responses: { 200: { content: { "application/json": { schema: historyShape } }, description: "Stored status rows: each change, a sample every five minutes, and each time it went offline." }, ...errorResponses({ 400: "Bad since or limit", 403: "Admin access is required", 404: "Robot not found" }) },
});
robotStatusRoutes.openapi(historyRoute, (c) => {
  const device = findRobot(c.req.valid("param").id);
  if (!device) return c.json({ error: ROBOT_NOT_FOUND }, 404);
  const { since, limit, days } = c.req.valid("query");
  const answer = historyAnswer(device, since, limit, days);
  return answer.ok ? c.json(answer.body, 200) : c.json({ error: answer.error }, 400);
});
