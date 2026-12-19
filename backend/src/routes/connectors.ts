// AGENT-SVC-01: add, list, test and remove outside services. Owner and admin only.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { addConnector, listConnectors, removeConnector, testConnector } from "@/lib/connectors/manage";
import type { InstanceDeps } from "@/lib/connectors/instances";

const View = z.object({ id: z.string(), type: z.string(), instance: z.string(), label: z.string(), address: z.string(), status_page: z.string() }).openapi("Connector");
const Body = z.object({ label: z.string().max(200), address: z.string().max(200), status_page: z.string().max(100).optional(), type: z.enum(["uptime_kuma", "paperless", "mealie"]).optional(), token: z.string().max(500).optional() }).openapi("ConnectorCreate");
const params = z.object({ id: z.string().min(1) });
const NOT_FOUND = { error: "That service is not on the list any more." };

const listRoute = createRoute({ method: "get", path: "/", tags: ["Connectors"], summary: "List added services", middleware: [requireRole("owner", "admin")] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ connectors: z.array(View) }) } }, description: "Added services." }, ...errorResponses({ 401: "Sign in first", 403: "Admins only" }) } });
const addRoute = createRoute({ method: "post", path: "/", tags: ["Connectors"], summary: "Add a service", middleware: [requireRole("owner", "admin")] as const,
  request: { body: { content: { "application/json": { schema: Body } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: View } }, description: "Added." }, ...errorResponses({ 400: "It could not be added", 401: "Sign in first", 403: "Admins only" }) } });
const removeRoute = createRoute({ method: "delete", path: "/{id}", tags: ["Connectors"], summary: "Remove a service", middleware: [requireRole("owner", "admin")] as const, request: { params },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Removed." }, ...errorResponses({ 401: "Sign in first", 403: "Admins only", 404: "Not found" }) } });
const testRoute = createRoute({ method: "post", path: "/{id}/test", tags: ["Connectors"], summary: "Test a service", middleware: [requireRole("owner", "admin")] as const, request: { params },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.boolean(), message: z.string() }) } }, description: "Result in plain words." }, ...errorResponses({ 401: "Sign in first", 403: "Admins only", 404: "Not found" }) } });

export const connectorsRoutes = apiRouter();
let testDeps: InstanceDeps = {};
export function __setConnectorTestDepsForTests(deps: InstanceDeps): void { testDeps = deps; }
connectorsRoutes.openapi(listRoute, (c) => c.json({ connectors: listConnectors() }, 200));
connectorsRoutes.openapi(addRoute, (c) => {
  const body = c.req.valid("json");
  const result = addConnector({ label: body.label, address: body.address, statusPage: body.status_page, type: body.type, token: body.token });
  return result.ok ? c.json(result.value, 200) : c.json({ error: result.error }, 400);
});
connectorsRoutes.openapi(removeRoute, (c) => removeConnector(c.req.valid("param").id) ? c.json({ ok: true as const }, 200) : c.json(NOT_FOUND, 404));
connectorsRoutes.openapi(testRoute, async (c) => {
  const result = await testConnector(c.req.valid("param").id, testDeps);
  return result ? c.json(result, 200) : c.json(NOT_FOUND, 404);
});
