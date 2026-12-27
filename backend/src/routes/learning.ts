import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, respond } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { editFact, forgetFact, forgetMe, listFacts, markRight, markWrong, notThisPerson } from "@/lib/learning/toldFacts";

// Continual learning, People page: a person's own learned facts and guesses (nobody else's: others get a count) and the actions
// Right, Wrong, Forget, Not this person. lib/learning/toldFacts.ts holds every rule; this is the HTTP edge.
export const learningRoutes = apiRouter();

const Fact = z.object({ id: z.string(), text: z.string(), status: z.string().nullable(), origin: z.string().nullable(), evidence_count: z.number().int(), groups: z.number().int(), first_at: z.string().nullable(), last_at: z.string().nullable(), source: z.string(), guess: z.boolean() }).describe("One learned fact, with where it came from.");
const Params = z.object({ id: z.string().describe("The fact's id.").openapi({ example: "mem-a1b2c3d4e5f6" }) });
const PersonParams = z.object({ person_id: z.string().describe("Whose facts. Anyone but that person gets a count only.") });
const refusals = { 400: "That could not be saved. Try again", 401: "Sign in first", 404: "No such fact. It may already be forgotten" } as const;
const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ content: { "application/json": { schema } }, description });

learningRoutes.openapi(createRoute({
  method: "get", path: "/people/{person_id}/facts", tags: ["Learning"], summary: "What Home learned about a person (their own view; others see a count)", middleware: [requireAuth] as const, request: { params: PersonParams },
  responses: { 200: json(z.object({ facts: z.array(Fact), guesses: z.array(Fact), count: z.number().int(), own: z.boolean() }), "Facts and guesses, apart."), ...errorResponses({ 401: refusals[401] }) },
}), (c) => c.json(listFacts(c.get("person"), c.req.valid("param").person_id), 200));

learningRoutes.openapi(createRoute({
  method: "post", path: "/facts/{id}/right", tags: ["Learning"], summary: "That is right: adds your own word to the fact", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: json(Fact, "The fact after."), ...errorResponses({ ...refusals }) },
}), (c) => respond(c, markRight(c.get("person"), c.req.valid("param").id, new Date().toISOString())));

learningRoutes.openapi(createRoute({
  method: "post", path: "/facts/{id}/wrong", tags: ["Learning"], summary: "That is wrong: it is not relearned from watching for 180 days", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: json(z.object({ blocked_until: z.string() }), "Blocked until this time."), ...errorResponses({ ...refusals }) },
}), (c) => respond(c, markWrong(c.get("person"), c.req.valid("param").id, new Date().toISOString())));

learningRoutes.openapi(createRoute({
  method: "post", path: "/facts/{id}/edit", tags: ["Learning"], summary: "Rewrite a fact: the new words count as told by you", middleware: [requireAuth] as const,
  request: { params: Params, body: { content: { "application/json": { schema: z.object({ text: z.string().min(1).max(500) }) } } } },
  responses: { 200: json(Fact, "The fact after."), ...errorResponses({ ...refusals }) },
}), (c) => respond(c, editFact(c.get("person"), c.req.valid("param").id, c.req.valid("json").text, new Date().toISOString())));

learningRoutes.openapi(createRoute({
  method: "delete", path: "/facts/{id}", tags: ["Learning"], summary: "Forget this fact and its evidence", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: json(z.object({ id: z.string() }), "Forgotten."), ...errorResponses({ ...refusals }) },
}), (c) => respond(c, forgetFact(c.get("person"), c.req.valid("param").id, new Date().toISOString())));

learningRoutes.openapi(createRoute({
  method: "post", path: "/facts/{id}/not-this-person", tags: ["Learning"], summary: "Not this person: move those sightings to somebody else", middleware: [requireAuth] as const,
  request: { params: Params, body: { content: { "application/json": { schema: z.object({ encounter_ids: z.array(z.string()).min(1), to_person_id: z.string() }) } } } },
  responses: { 200: json(z.object({ moved: z.number().int() }), "How many sightings moved."), ...errorResponses({ ...refusals }) },
}), (c) => { const b = c.req.valid("json"); return respond(c, notThisPerson(c.get("person"), c.req.valid("param").id, b.encounter_ids, b.to_person_id, new Date().toISOString())); });

learningRoutes.openapi(createRoute({
  method: "post", path: "/forget-me", tags: ["Learning"], summary: "Forget everything learned about me", middleware: [requireAuth] as const,
  responses: { 200: json(z.object({ forgotten: z.number().int() }), "How many facts were forgotten."), ...errorResponses({ 401: refusals[401] }) },
}), (c) => c.json(forgetMe(c.get("person").id, new Date().toISOString()), 200));
