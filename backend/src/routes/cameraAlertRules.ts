import { createRoute, z } from "@hono/zod-openapi";
import { CameraAlertRule } from "@maipai/spec/gen/ts/camera-alert-rule.js";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOwnerOrAdmin } from "@/lib/access";
import { db } from "@/db";
import { people } from "@/db/schema";
import { isNull, inArray } from "drizzle-orm";
import { speakerAgeBand } from "@/lib/ageBand";
import { listCameraAlertRules, getCameraAlertRule, saveCameraAlertRule, deleteCameraAlertRule } from "@/lib/perception/cameraAlertStore";
import { recentFrigateRecognitions } from "@/lib/perception/frigateMqtt";
import { evaluate } from "@/lib/perception/alertRules";

export const cameraAlertRulesRoutes = apiRouter();
const RuleBody = CameraAlertRule;
const Id = z.object({ id: z.string().regex(/^alert-rule-[a-z0-9-]+$/) });
function admin(c: any) { return isOwnerOrAdmin(c.get("person")); }
function checkRecipients(rule: z.infer<typeof CameraAlertRule>): string | null {
  const rows = db.select().from(people).where(inArray(people.id, rule.recipients)).all();
  if (rows.length !== rule.recipients.length) return "A recipient does not exist. Choose an existing adult person.";
  const now = new Date();
  if (rows.some((person) => speakerAgeBand(person, now) !== "adult")) return "Camera alerts can only go to adults. Remove the child or teen recipient and choose an adult.";
  return null;
}
const denied = (c: any) => c.json({ error: "Only an owner or admin can manage camera alert rules." }, 403);

cameraAlertRulesRoutes.openapi(createRoute({ method: "get", path: "/", tags: ["Camera alerts"], summary: "List camera alert rules", middleware: [requireAuth] as const, responses: { 200: { content: { "application/json": { schema: z.array(RuleBody) } }, description: "Rules" }, ...errorResponses({ 401: "Sign in", 403: "Admin only" }) } }), (c) => admin(c) ? c.json(listCameraAlertRules(), 200) : denied(c));
cameraAlertRulesRoutes.openapi(createRoute({ method: "post", path: "/", tags: ["Camera alerts"], summary: "Create a camera alert rule", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: RuleBody } } } }, responses: { 201: { content: { "application/json": { schema: RuleBody } }, description: "Created" }, ...errorResponses({ 400: "Invalid rule or recipient", 401: "Sign in", 403: "Admin only" }) } }), (c) => {
  if (!admin(c)) return denied(c); const rule = c.req.valid("json"); const problem = checkRecipients(rule); if (problem) return c.json({ error: problem }, 400);
  if (getCameraAlertRule(rule.id)) return c.json({ error: "A rule with this id already exists. Choose another id." }, 409);
  saveCameraAlertRule(rule); return c.json(rule, 201);
});
cameraAlertRulesRoutes.openapi(createRoute({ method: "put", path: "/{id}", tags: ["Camera alerts"], summary: "Update a camera alert rule", middleware: [requireAuth] as const, request: { params: Id, body: { content: { "application/json": { schema: RuleBody } } } }, responses: { 200: { content: { "application/json": { schema: RuleBody } }, description: "Updated" }, ...errorResponses({ 400: "Invalid rule or recipient", 401: "Sign in", 403: "Admin only", 404: "Missing rule" }) } }), (c) => {
  if (!admin(c)) return denied(c); const { id } = c.req.valid("param"), rule = c.req.valid("json"); if (rule.id !== id) return c.json({ error: "The body id must match the path id." }, 400); if (!getCameraAlertRule(id)) return c.json({ error: "Camera alert rule not found." }, 404); const problem = checkRecipients(rule); if (problem) return c.json({ error: problem }, 400); saveCameraAlertRule(rule); return c.json(rule, 200);
});
cameraAlertRulesRoutes.openapi(createRoute({ method: "delete", path: "/{id}", tags: ["Camera alerts"], summary: "Delete a camera alert rule", middleware: [requireAuth] as const, request: { params: Id }, responses: { 204: { description: "Deleted" }, ...errorResponses({ 401: "Sign in", 403: "Admin only", 404: "Missing rule" }) } }), (c) => { if (!admin(c)) return denied(c); return deleteCameraAlertRule(c.req.valid("param").id) ? c.body(null, 204) : c.json({ error: "Camera alert rule not found." }, 404); });

const Preview = z.object({ rule: RuleBody });
cameraAlertRulesRoutes.openapi(createRoute({ method: "post", path: "/preview", tags: ["Camera alerts"], summary: "Preview a rule against recent recognitions without sending notices", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: Preview } } } }, responses: { 200: { content: { "application/json": { schema: z.array(z.object({ result: z.number(), send: z.boolean(), reason: z.string(), text: z.string() })) } }, description: "Preview verdicts" }, ...errorResponses({ 401: "Sign in", 403: "Admin only" }) } }), (c) => {
  if (!admin(c)) return denied(c); const { rule } = c.req.valid("json"); let i = 0;
  return c.json(recentFrigateRecognitions().map((result) => { const verdict = evaluate(rule, result, {}, Date.now(), { localTime: { day: new Date().getDay(), hhmm: new Date().toTimeString().slice(0, 5) }, homeMode: "home", cameraZones: (result as { zones?: string[] }).zones ?? [], eventId: `preview-${i}`, camera: result.source_id }); return { result: i++, send: verdict.send, reason: verdict.reason, text: verdict.text }; }), 200);
});
