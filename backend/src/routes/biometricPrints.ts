// FACE-01: enrollment is always hub-owned - see lib/biometricPrints.ts's
// own header for the full design. Reads/writes both require
// requireAuth; the actual self-or-MANAGEABLE_BY (list, delete) and
// never-a-child-for-themself (create) authorization lives in
// lib/biometricPrints.ts, the same split routes/relationships.ts
// already uses (route: who's signed in; lib: what they're allowed to do
// to whom). A code review (2026-09-28) found the list route skipping
// that split entirely - requireAuth alone let any signed-in person read
// anyone else's enrollment metadata - so every handler here now passes
// the actor through to its lib function rather than trusting
// requireAuth to be enough on its own.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth, requireDeviceSession } from "@/middleware/auth";
import { createBiometricPrint, enrollBiometricPrints, listBiometricPrints, deleteBiometricPrint, listPrintsForSync, listPerformerPrints, forgetPerformerPrint } from "@/lib/biometricPrints";

export const biometricPrintsRoutes = apiRouter();

function createStatusFor(status: number): 400 | 403 {
  return status === 403 ? 403 : 400;
}

function deleteStatusFor(status: number): 403 | 404 {
  return status === 404 ? 404 : 403;
}

function listStatusFor(status: number): 400 | 403 {
  return status === 403 ? 403 : 400;
}

const SummarySchema = z.object({
  id: z.string(),
  person_id: z.string(),
  subject_kind: z.enum(["household", "met_at_home", "performer"]),
  subject_name: z.string().optional(),
  modality: z.enum(["face", "voice"]),
  model_id: z.string(),
  model_sha256: z.string(),
  dim: z.number(),
  captured_by: z.string().nullable(),
  consent_at: z.string(),
  consented_by_person_id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  deleted_at: z.string().nullable(),
  hlc: z.string(),
});

const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Biometric prints"],
  summary: "A person's enrolled biometric prints (metadata only, never the embedding)",
  middleware: [requireAuth] as const,
  request: { query: z.object({ personId: z.string() }) },
  responses: {
    200: { content: { "application/json": { schema: z.array(SummarySchema) } }, description: "One row per accepted enrollment sample." },
    ...errorResponses({ 400: "No such person", 401: "Not signed in", 403: "Not allowed to see this person's biometric prints" }),
  },
});
biometricPrintsRoutes.openapi(listRoute, (c) => {
  const actor = c.get("person");
  const { personId } = c.req.valid("query");
  const result = listBiometricPrints(actor, personId);
  if (!result.ok) return c.json({ error: result.error }, listStatusFor(result.status));
  return c.json(result.value, 200);
});

const createRoute_ = createRoute({
  method: "post",
  path: "/",
  tags: ["Biometric prints"],
  summary: "Enroll one biometric sample for a person, consented by the signed-in actor",
  middleware: [requireAuth] as const,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            person_id: z.string(),
            model_id: z.string(),
            embedding: z.array(z.number()).min(1),
            captured_by: z.string().nullable().optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: { content: { "application/json": { schema: SummarySchema } }, description: "Enrolled. consent_at/consented_by_person_id are the signed-in actor's, right now - never client-supplied." },
    ...errorResponses({ 400: "Unknown model, wrong dimension, or no such person", 401: "Not signed in", 403: "Not allowed to consent for this person" }),
  },
});
biometricPrintsRoutes.openapi(createRoute_, (c) => {
  const actor = c.get("person");
  const result = createBiometricPrint(actor, c.req.valid("json"));
  if (!result.ok) return c.json({ error: result.error }, createStatusFor(result.status));
  return c.json(result.value, 201);
});

// FACE-02Q (#201): a whole enrollment in one request, replacing the
// person's previous face set atomically. Additive: the single-sample POST
// above is unchanged (the robot and other clients may use it) and never
// replaces anything.
const enrollRoute = createRoute({
  method: "post",
  path: "/enrollments",
  tags: ["Biometric prints"],
  summary: "Save a whole face enrollment at once, replacing the person's previous face set in the same transaction",
  middleware: [requireAuth] as const,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            person_id: z.string(),
            model_id: z.string(),
            samples: z.array(z.object({ embedding: z.array(z.number()).min(1), captured_by: z.string().nullable().optional() })).min(1).max(50),
            replace: z.boolean().optional().default(true),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      content: { "application/json": { schema: z.object({ prints: z.array(SummarySchema), replaced: z.number() }) } },
      description:
        "All samples saved. With replace (the default) the person's previous live face prints, of any face model, were tombstoned in the same transaction; `replaced` counts them. Voice prints are never touched. All or nothing: any invalid sample or write error saves nothing and leaves the old set live.",
    },
    ...errorResponses({ 400: "Unknown model, wrong dimension, empty batch, or no such person", 401: "Not signed in", 403: "Not allowed to consent for this person" }),
  },
});
biometricPrintsRoutes.openapi(enrollRoute, (c) => {
  const actor = c.get("person");
  const result = enrollBiometricPrints(actor, c.req.valid("json"));
  if (!result.ok) return c.json({ error: result.error }, createStatusFor(result.status));
  return c.json(result.value, 201);
});

// PERCEPT-28: the performer store. Registered before the `/{id}` route below so a literal path always wins over the catch-all.
const performersRoute = createRoute({
  method: "get",
  path: "/performers",
  tags: ["Biometric prints"],
  summary: "Every remembered performer (metadata only, never the embedding)",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.array(SummarySchema) } }, description: "One row per live performer print, each carrying the name the companion says." },
    ...errorResponses({ 400: "Not allowed to see the remembered performers", 401: "Not signed in", 403: "Only an owner or admin can see the remembered performers" }),
  },
});
biometricPrintsRoutes.openapi(performersRoute, (c) => {
  const actor = c.get("person");
  const result = listPerformerPrints(actor);
  if (!result.ok) return c.json({ error: result.error }, listStatusFor(result.status));
  return c.json(result.value, 200);
});

const forgetPerformerRoute = createRoute({
  method: "delete",
  path: "/performers/{id}",
  tags: ["Biometric prints"],
  summary: "Forget one remembered performer",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "print-a1b2c3") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Tombstoned: the embedding is scrubbed, so this performer is never recalled again." },
    ...errorResponses({ 401: "Not signed in", 403: "Only an owner or admin can forget a remembered performer", 404: "No such performer print" }),
  },
});
biometricPrintsRoutes.openapi(forgetPerformerRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const result = forgetPerformerPrint(actor, id);
  if (!result.ok) return c.json({ error: result.error }, deleteStatusFor(result.status));
  return c.json(result.value, 200);
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/{id}",
  tags: ["Biometric prints"],
  summary: "Revoke one biometric sample",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "print-a1b2c3") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Tombstoned: the embedding is scrubbed, the row's metadata stays as evidence a consent once existed." },
    ...errorResponses({ 401: "Not signed in", 403: "Not allowed to revoke this print", 404: "No such biometric print" }),
  },
});
biometricPrintsRoutes.openapi(deleteRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const result = deleteBiometricPrint(actor, id);
  if (!result.ok) return c.json({ error: result.error }, deleteStatusFor(result.status));
  return c.json(result.value, 200);
});

// FACE-03: the full spec record, embedding included - see
// lib/biometricPrints.ts's own header and listPrintsForSync() doc
// comment for why this is the one sanctioned exception to "the
// embedding never leaves this module." Device-gated, not person-gated:
// requireDeviceSession("robot", "camera") replaces requireAuth here on
// purpose, so even a household owner's own browser session gets 403, not
// 200 - and specifically "camera", not just any robot, since a robot
// with no camera has no legitimate reason to hold face-recognition data.
const FullPrintSchema = SummarySchema.extend({
  embedding: z.array(z.number()),
  // FACE-WATCH-01: the print owner's own `person.vision.watch`; the robot keeps the stricter of this and its device level.
  vision_watch: z.enum(["off", "presence", "identify"]),
});

const syncRoute = createRoute({
  method: "get",
  path: "/sync",
  tags: ["Biometric prints"],
  summary: "Every live face print, full records including the embedding - a paired robot device only",
  middleware: [requireDeviceSession("robot", "camera")] as const,
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ as_of: z.string(), prints: z.array(FullPrintSchema) }) } },
      description: "A wholesale snapshot of every live (non-tombstoned) face print, decrypted. Voice prints are never included.",
    },
    ...errorResponses({
      401: "Not signed in at all (including a revoked device's session)",
      403: "Signed in, but not a robot device with the camera capability - an ordinary person session included",
    }),
  },
});
biometricPrintsRoutes.openapi(syncRoute, (c) => {
  const prints = listPrintsForSync();
  return c.json({ as_of: new Date().toISOString(), prints }, 200);
});
