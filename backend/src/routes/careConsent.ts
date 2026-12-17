// Care consent routes (docs/design/care-consent-2026-12-17.md). Same split
// routes/biometricPrints.ts already uses: route says who's signed in
// (requireAuth), lib/careConsent.ts says what they're allowed to do. Every
// handler passes the actor through, and every row is always for the
// signed-in person - their own sign-in is the yes.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { CARE_SCENARIOS, giveConsent, withdrawConsent, listConsents, type CareScenario } from "@/lib/careConsent";

export const careConsentRoutes = apiRouter();

const scenarioSchema = z.enum(CARE_SCENARIOS);

const ConsentSchema = z.object({
  id: z.string(),
  scenario: scenarioSchema,
  person_id: z.string(),
  given_by: z.string(),
  carers: z.array(z.string()),
  given_at: z.string(),
  withdrawn_at: z.string().nullable(),
  hlc: z.string(),
});

const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Care consents"],
  summary: "Every consent the signed-in person has given, withdrawn or not",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(ConsentSchema) } }, description: "One row per recorded yes, each naming its carers." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
careConsentRoutes.openapi(listRoute, (c) => {
  const actor = c.get("person");
  return c.json(listConsents(actor), 200);
});

const giveRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Care consents"],
  summary: "Give a yes for one care scenario, naming the carers to be told",
  middleware: [requireAuth] as const,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ scenario: scenarioSchema, carers: z.array(z.string()).min(1) }),
        },
      },
    },
  },
  responses: {
    201: { content: { "application/json": { schema: ConsentSchema } }, description: "Stored. A previous yes for the same scenario was withdrawn in the same call." },
    ...errorResponses({ 400: "Unknown scenario, no carers named, or a carer is not an adult household profile", 401: "Not signed in", 403: "The signed-in person is a child, teen or guest" }),
  },
});
careConsentRoutes.openapi(giveRoute, (c) => {
  const actor = c.get("person");
  const result = giveConsent(actor, c.req.valid("json"));
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json(result.value, 201);
});

const withdrawRoute = createRoute({
  method: "delete",
  path: "/{scenario}",
  tags: ["Care consents"],
  summary: "Withdraw the signed-in person's active yes for one scenario",
  middleware: [requireAuth] as const,
  request: { params: z.object({ scenario: scenarioSchema }) },
  responses: {
    200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Withdrawn at once: waiting questions drop and held notices are deleted unsent." },
    404: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "No active yes for that scenario" },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
careConsentRoutes.openapi(withdrawRoute, (c) => {
  const actor = c.get("person");
  const scenario = c.req.valid("param").scenario as CareScenario;
  const withdrew = withdrawConsent(actor, scenario);
  if (!withdrew) return c.json({ error: `No active care consent for "${scenario}". Give one first with POST /api/care-consents.` }, 404);
  return c.json({ success: true as const }, 200);
});