import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isAdultRole } from "@/lib/audience";
import { createInboundPairing } from "@/lib/inbound/pairing";
import { inboundEnabled, linkedCount, unlink } from "@/lib/inbound/service";

export const telegramLinkRoutes = apiRouter();

const ADULTS = "Messaging Home from Telegram is for adults.";
const OFF = "Messaging from Telegram is off. An admin turns it on in Settings, under Notifications.";
const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ content: { "application/json": { schema } }, description });

telegramLinkRoutes.openapi(createRoute({
  method: "get", path: "/", tags: ["Telegram"], summary: "Whether I can message Home from Telegram", middleware: [requireAuth] as const,
  responses: { 200: json(z.object({ available: z.boolean(), linked: z.boolean() }), "Status."), ...errorResponses({ 401: "Not signed in" }) },
}), (context) => {
  const person = context.get("person");
  return context.json({ available: inboundEnabled() && isAdultRole(person.role), linked: linkedCount(person.id) > 0 }, 200);
});

telegramLinkRoutes.openapi(createRoute({
  method: "post", path: "/code", tags: ["Telegram"], summary: "Make a one-time code to link my Telegram", middleware: [requireAuth] as const,
  responses: { 200: json(z.object({ code: z.string(), expires_at: z.string() }), "Send it to the bot as /pair CODE."), ...errorResponses({ 401: "Not signed in", 403: ADULTS, 409: OFF }) },
}), (context) => {
  const person = context.get("person");
  if (!isAdultRole(person.role)) return context.json({ error: ADULTS }, 403);
  if (!inboundEnabled()) return context.json({ error: OFF }, 409);
  const made = createInboundPairing({ personId: person.id, band: "adult", capabilities: [] });
  return context.json({ code: made.code, expires_at: new Date(made.expiresAt).toISOString() }, 200);
});

telegramLinkRoutes.openapi(createRoute({
  method: "delete", path: "/", tags: ["Telegram"], summary: "Unlink my Telegram", middleware: [requireAuth] as const,
  responses: { 200: json(z.object({ ok: z.boolean() }), "Unlinked."), ...errorResponses({ 401: "Not signed in" }) },
}), (context) => { unlink(context.get("person").id); return context.json({ ok: true }, 200); });
