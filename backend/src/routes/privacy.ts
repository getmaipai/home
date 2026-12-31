import { createRoute, z } from "@hono/zod-openapi";
import { requireAuth } from "@/middleware/auth";
import { privacyPageData } from "@/lib/privacy";
import { storedData } from "@/lib/privacyStored";
import type { AppEnv } from "@/types";
import { apiRouter, errorResponses } from "@/lib/openapi";

export const privacyRoutes = apiRouter();

const privacyConnection = z.object({ id: z.string(), source: z.string(), sourceKind: z.enum(["plugin", "platform"]), destination: z.string(), when: z.string(), what: z.string(), who: z.string(), optIn: z.boolean(), retention: z.string(), direction: z.enum(["outbound", "inbound"]) }).strict();
const privacySchema = z.object({ connections: z.array(privacyConnection), offlinePlugins: z.array(z.string()) }).openapi("PrivacyPageData");
const privacyRoute = createRoute({ method: "get", path: "/", tags: ["Privacy"], summary: "Show what leaves the house", middleware: [requireAuth] as const, responses: { 200: { content: { "application/json": { schema: privacySchema } }, description: "Privacy connection table." }, ...errorResponses({ 401: "Not signed in" }) } });

// Any signed-in household member, deliberately not owner/admin only.
// This is the page that tells a family what leaves their house; gating
// it behind an admin role would make the promise checkable only by the
// person who already knows. Nothing here is personal data or a secret:
// it is the same table the manifests already declare in the open.
privacyRoutes.openapi(privacyRoute, (c) => {
  return c.json(privacyPageData(), 200);
});

const storedSchema = z.object({ stores: z.array(z.object({ id: z.string(), label: z.string(), why: z.string(), items: z.array(z.string()) }).strict()) }).openapi("StoredData");
const storedRoute = createRoute({ method: "get", path: "/stored", tags: ["Privacy"], summary: "Show what Home stores about people and places, and why", middleware: [requireAuth] as const, responses: { 200: { content: { "application/json": { schema: storedSchema } }, description: "An owner or admin sees the household's stores; everybody else sees their own." }, ...errorResponses({ 401: "Not signed in" }) } });
privacyRoutes.openapi(storedRoute, (c) => c.json({ stores: storedData(c.get("person")) }, 200));
