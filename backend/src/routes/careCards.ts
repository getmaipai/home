// CARE-CARD-01: the HTTP boundary of lib/careCards.ts, which holds who may read and write. A person signed in on their own browser only: a paired
// device (a robot, a television) never reads or writes a card. Nothing about a card is logged here.
import { createRoute, z } from "@hono/zod-openapi";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { CareCard } from "@maipai/spec/gen/ts/care-card.js";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { CareCardInput, listCareSubjects, removeCareCard, saveCareCard } from "@/lib/careCards";
import { requireAuth, resolveHumanSession } from "@/middleware/auth";
import type { AppEnv } from "@/types";

export const careCardRoutes = apiRouter();

const humanOnly = createMiddleware<AppEnv>(async (c, next) => {
  const token = getCookie(c, "session");
  if (!token || !resolveHumanSession(token)) return c.json({ error: "A paired device cannot open emergency cards. Sign in on your own browser." }, 403);
  await next();
});

const Subject = z.object({ id: z.string(), name: z.string(), kind: z.enum(["person", "pet"]), can_edit: z.boolean(), card: CareCard.nullable() });
const params = idParamSchema("id", "ent-a1b2c3");

careCardRoutes.openapi(createRoute({
  method: "get", path: "/", tags: ["Emergency cards"], summary: "The people and pets whose emergency card you may see",
  middleware: [requireAuth, humanOnly] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(Subject) } }, description: "Each with its card, or null." }, ...errorResponses({ 401: "Not signed in", 403: "Not allowed" }) },
}), (c) => c.json(listCareSubjects(c.get("person")), 200));

careCardRoutes.openapi(createRoute({
  method: "put", path: "/{id}", tags: ["Emergency cards"], summary: "Save a person's or pet's emergency card",
  middleware: [requireAuth, humanOnly] as const,
  request: { params, body: { content: { "application/json": { schema: CareCardInput } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: CareCard } }, description: "Saved." }, ...errorResponses({ 400: "A value is too long", 401: "Not signed in", 403: "Not allowed", 404: "No such card" }) },
}), (c) => {
  const result = saveCareCard(c.get("person"), c.req.valid("param").id, c.req.valid("json"));
  return result.ok ? c.json(result.value, 200) : c.json({ error: result.error }, result.status);
});

careCardRoutes.openapi(createRoute({
  method: "delete", path: "/{id}", tags: ["Emergency cards"], summary: "Delete a person's or pet's emergency card",
  middleware: [requireAuth, humanOnly] as const,
  request: { params },
  responses: { 200: { content: { "application/json": { schema: z.object({ id: z.string() }) } }, description: "Deleted." }, ...errorResponses({ 401: "Not signed in", 403: "Not allowed", 404: "No such card" }) },
}), (c) => {
  const result = removeCareCard(c.get("person"), c.req.valid("param").id);
  return result.ok ? c.json(result.value, 200) : c.json({ error: result.error }, result.status);
});
