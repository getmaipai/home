// INTEG-P1: confirm, test, reauth and options for connected services, plus the Home Assistant browser sign-in. Owner and admin only.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { beginHaOauth, finishHaOauth } from "@/lib/connectors/haOauth";
import { listDefinitions } from "@/lib/connectors/definitions/index";
import { ignoreCard, listCards, runDiscovery } from "@/lib/connectors/discovery";
import { confirmSetup, listIntegrationViews, recordPlexInstance, reauthIntegration, setIntegrationOptions, testIntegration } from "@/lib/connectors/setup";
import { pollPlexPin, startPlexPin } from "@/lib/connectors/plexPin";
import type { PersonRow } from "@/types";

const View = z.object({ id: z.string(), type: z.string(), instance: z.string(), label: z.string(), address: z.string(), unique_id: z.string(), virtual: z.boolean() }).openapi("Integration");
const Outcome = z.object({ ok: z.boolean(), role: z.string(), over_privileged: z.string().optional(), features: z.array(z.string()), problem: z.string().optional(), message: z.string() }).openapi("IntegrationTest");
const CardView = z.object({ id: z.string(), type: z.string(), unique_id: z.string(), label: z.string(), address: z.string(), version: z.string() }).openapi("DiscoveredService");
const ConfirmBody = z.object({ token: z.string().max(500), address: z.string().max(200).optional(), label: z.string().max(200).optional() }).openapi("IntegrationConfirm");
const ManualBody = ConfirmBody.extend({ type: z.string().min(1) }).openapi("IntegrationAdd");
const ReauthBody = z.object({ token: z.string().max(500) }).openapi("IntegrationReauth");
const OptionsBody = z.object({ options: z.record(z.string(), z.string()) }).openapi("IntegrationOptions");
const OauthBody = z.object({ address: z.string().max(200) }).openapi("HomeAssistantOauthStart");
const params = z.object({ type: z.string().min(1), instance: z.string().min(1) });
const discoveredParams = z.object({ id: z.string().min(1) });
const pinParams = z.object({ id: z.string().regex(/^\d+$/) });
const NOT_FOUND = { error: "That service is not on the list any more." };
const cardOf = (card: ReturnType<typeof listCards>[number]) => ({ id: card.id, type: card.type, unique_id: card.uniqueId, label: card.label, address: card.address, version: card.version });

const listRoute = createRoute({ method: "get", path: "/", tags: ["Integrations"], summary: "List connected services and what was found", middleware: [requireRole("owner", "admin")] as const,
  request: { query: z.object({ refresh: z.string().optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ instances: z.array(View), discovered: z.array(CardView), types: z.array(z.object({ type: z.string(), name: z.string() })) }) } }, description: "Connected services, pending cards and the known types." }, ...errorResponses({ 401: "Sign in first", 403: "Admins only" }) } });
const confirmRoute = createRoute({ method: "post", path: "/discovered/{id}/confirm", tags: ["Integrations"], summary: "Connect a discovered service", middleware: [requireRole("owner", "admin")] as const, request: { params: discoveredParams, body: { content: { "application/json": { schema: ConfirmBody } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: View.extend({ test: Outcome }) } }, description: "Connected." }, ...errorResponses({ 400: "It could not be connected", 401: "Sign in first", 403: "Admins only", 404: "Not found" }) } });
const ignoreRoute = createRoute({ method: "post", path: "/discovered/{id}/ignore", tags: ["Integrations"], summary: "Hide a discovered service", middleware: [requireRole("owner", "admin")] as const, request: { params: discoveredParams },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Hidden." }, ...errorResponses({ 401: "Sign in first", 403: "Admins only", 404: "Not found" }) } });
const addRoute = createRoute({ method: "post", path: "/", tags: ["Integrations"], summary: "Add a service by address", middleware: [requireRole("owner", "admin")] as const,
  request: { body: { content: { "application/json": { schema: ManualBody } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: View.extend({ test: Outcome }) } }, description: "Connected." }, ...errorResponses({ 400: "It could not be connected", 401: "Sign in first", 403: "Admins only" }) } });
const testRoute = createRoute({ method: "post", path: "/{type}/{instance}/test", tags: ["Integrations"], summary: "Test a connected service", middleware: [requireRole("owner", "admin")] as const, request: { params },
  responses: { 200: { content: { "application/json": { schema: Outcome } }, description: "Result in plain words." }, ...errorResponses({ 401: "Sign in first", 403: "Admins only", 404: "Not found" }) } });
const reauthRoute = createRoute({ method: "post", path: "/{type}/{instance}/reauth", tags: ["Integrations"], summary: "Try a new token", middleware: [requireRole("owner", "admin")] as const, request: { params, body: { content: { "application/json": { schema: ReauthBody } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: Outcome } }, description: "Result in plain words." }, ...errorResponses({ 400: "It could not be reconnected", 401: "Sign in first", 403: "Admins only" }) } });
const optionsRoute = createRoute({ method: "put", path: "/{type}/{instance}/options", tags: ["Integrations"], summary: "Set per-service options", middleware: [requireRole("owner", "admin")] as const, request: { params, body: { content: { "application/json": { schema: OptionsBody } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Saved." }, ...errorResponses({ 400: "Those options were refused", 401: "Sign in first", 403: "Admins only" }) } });
const oauthStartRoute = createRoute({ method: "post", path: "/home_assistant/oauth/start", tags: ["Integrations"], summary: "Start the Home Assistant sign-in", middleware: [requireRole("owner", "admin")] as const,
  request: { body: { content: { "application/json": { schema: OauthBody } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: z.object({ authorizeUrl: z.string() }) } }, description: "Open this URL to sign in." }, ...errorResponses({ 401: "Sign in first", 403: "Admins only" }) } });
const oauthCallbackRoute = createRoute({ method: "get", path: "/oauth/ha/callback", tags: ["Integrations"], summary: "Finish the Home Assistant sign-in", middleware: [requireRole("owner", "admin")] as const,
  request: { query: z.object({ code: z.string().optional(), state: z.string().optional() }) },
  responses: { 200: { content: { "text/html": { schema: z.string() } }, description: "The result in plain words." }, ...errorResponses({ 401: "Sign in first", 403: "Admins only" }) } });
const plexStartRoute = createRoute({ method: "post", path: "/plex/pin", tags: ["Integrations"], summary: "Start the Plex sign-in", middleware: [requireRole("owner", "admin", "adult")] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ id: z.number(), code: z.string(), authUrl: z.string() }) } }, description: "Open this URL to sign in to Plex." }, ...errorResponses({ 401: "Sign in first", 403: "Adults only", 502: "Plex did not answer" }) } });
const plexPollRoute = createRoute({ method: "post", path: "/plex/pin/{id}/poll", tags: ["Integrations"], summary: "Check whether the Plex sign-in finished", middleware: [requireRole("owner", "admin", "adult")] as const, request: { params: pinParams },
  responses: { 200: { content: { "application/json": { schema: z.object({ status: z.enum(["waiting", "linked", "error"]) }) } }, description: "Waiting, linked or an error. The token itself stays in settings." }, ...errorResponses({ 401: "Sign in first", 403: "Adults only" }) } });

export const integrationsRoutes = apiRouter();

integrationsRoutes.openapi(listRoute, async (c) => {
  if (c.req.valid("query").refresh === "1") await runDiscovery();
  return c.json({ instances: listIntegrationViews(), discovered: listCards().map(cardOf), types: listDefinitions().map((item) => ({ type: item.type, name: item.name })) }, 200);
});
integrationsRoutes.openapi(confirmRoute, async (c) => {
  const { id } = c.req.valid("param");
  const card = listCards().find((item) => item.id === id);
  if (!card) return c.json(NOT_FOUND, 404);
  const body = c.req.valid("json");
  const result = await confirmSetup({ type: card.type, address: body.address ?? card.address, token: body.token, label: body.label });
  return result.ok ? c.json(result.value, 200) : c.json({ error: result.error, ...(result.problem ? { problem: result.problem } : {}) }, 400);
});
integrationsRoutes.openapi(ignoreRoute, (c) => ignoreCard(c.req.valid("param").id) ? c.json({ ok: true as const }, 200) : c.json(NOT_FOUND, 404));
integrationsRoutes.openapi(addRoute, async (c) => {
  const body = c.req.valid("json");
  const result = await confirmSetup({ type: body.type, address: body.address ?? "", token: body.token, label: body.label });
  return result.ok ? c.json(result.value, 200) : c.json({ error: result.error, ...(result.problem ? { problem: result.problem } : {}) }, 400);
});
integrationsRoutes.openapi(testRoute, async (c) => {
  const { type, instance } = c.req.valid("param");
  const result = await testIntegration(type, instance);
  return result ? c.json(result, 200) : c.json(NOT_FOUND, 404);
});
integrationsRoutes.openapi(reauthRoute, async (c) => {
  const { type, instance } = c.req.valid("param");
  const result = await reauthIntegration(type, instance, c.req.valid("json").token);
  return result.ok ? c.json(result.value, 200) : c.json({ error: result.error, ...(result.problem ? { problem: result.problem } : {}) }, 400);
});
integrationsRoutes.openapi(optionsRoute, (c) => {
  const { type, instance } = c.req.valid("param");
  return setIntegrationOptions(type, instance, c.req.valid("json").options) ? c.json({ ok: true as const }, 200) : c.json({ error: "That instance is not on the list any more." }, 400);
});
integrationsRoutes.openapi(oauthStartRoute, (c) => c.json({ authorizeUrl: beginHaOauth({ address: c.req.valid("json").address, clientId: new URL(c.req.url).origin }).authorizeUrl }, 200));
integrationsRoutes.openapi(oauthCallbackRoute, async (c) => {
  const query = c.req.valid("query");
  const page = (body: string): Response => c.html(`<!doctype html><meta charset="utf-8"><title>Home Assistant sign-in</title><p>${body}</p>`);
  if (!query.code || !query.state) return page("The sign-in link carried no code. Start the Home Assistant sign-in again.");
  const done = await finishHaOauth({ code: query.code, state: query.state });
  const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return done.ok ? page(`Signed in to Home Assistant at ${escapeHtml(done.view.address)}. <a href="/settings/integrations">Back to integrations</a>.`) : page(escapeHtml(done.error));
});
integrationsRoutes.openapi(plexStartRoute, async (c) => {
  const started = await startPlexPin({ clientId: new URL(c.req.url).origin });
  if (started.error !== undefined) return c.json({ error: started.error }, 502);
  return c.json({ id: started.id, code: started.code, authUrl: started.authUrl }, 200);
});
integrationsRoutes.openapi(plexPollRoute, async (c) => {
  const { id } = c.req.valid("param");
  const person = c.get("person") as PersonRow;
  const polled = await pollPlexPin({ id: Number(id), personId: person.id, clientId: new URL(c.req.url).origin });
  // INTEG-P9: a finished sign-in leaves one plex row. A failure here never changes the response.
  if (polled.status === "linked") {
    try { await recordPlexInstance(); } catch { /* the row is best effort */ }
  }
  return c.json({ status: polled.status }, 200);
});