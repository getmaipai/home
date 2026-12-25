import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, idParamSchema, respond } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { changeGuidedSession, currentGuidedFor, startDeclaredGuidedSession, startGuidedSession, type GuidedVerb } from "@/lib/guidedSessionStore";

// HOME-07: a guided session holds "step N of M" for one conversation across turns. A package starts one with its steps, or by the id of a session its manifest declares; the chat chip
// reads it and offers Pause and Stop; the assistant's guided_step tool reads the current step. Everything is the signed-in person's own.
export const guidedSessionsRoutes = apiRouter();

const Step = z.object({ title: z.string().describe("Short name of the step (1 to 80 characters)."), text: z.string().describe("What the person does in this step (1 to 2000 characters)."), check: z.string().optional().describe("What the assistant confirms before moving on (up to 500 characters).") });
const GuidedSessionView = z.object({
  id: z.string(), conversation_id: z.string(), person_id: z.string(), package_id: z.string(), title: z.string(),
  total_steps: z.number().int(), current_step: z.number().int(), steps: z.array(Step),
  state: z.enum(["running", "paused", "done", "cancelled"]),
  label: z.string().describe("Step 2 of 5, or Done: 5 of 5 steps."), current_title: z.string(),
  created_at: z.string(), updated_at: z.string(),
}).describe("One guided session.");

const StartBody = z.object({
  conversation_id: z.string().describe("Your chat the session belongs to."),
  package_id: z.string().describe("The package that runs the steps (up to 100 characters)."),
  title: z.string().optional().describe("What the session is, up to 80 characters. Not used with session_id."),
  steps: z.array(Step).optional().describe("1 to 50 steps, in order. Not used with session_id."),
  session_id: z.string().optional().describe("A session the package declares in its manifest (contributes.guided_sessions); the title and steps come from the package."),
});

const startRoute = createRoute({
  method: "post", path: "/", tags: ["Guided sessions"], summary: "Start a guided session in a chat", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: StartBody } } } },
  responses: {
    201: { content: { "application/json": { schema: GuidedSessionView } }, description: "The new session, running on step 1." },
    ...errorResponses({ 400: "No steps, more than 50, or a title or step text out of range", 401: "Sign in first", 404: "Chat not found", 409: "This chat already has an open guided session" }),
  },
});

const currentRoute = createRoute({
  method: "get", path: "/current", tags: ["Guided sessions"], summary: "The open guided session of a chat", middleware: [requireAuth] as const,
  request: { query: z.object({ conversation_id: z.string().describe("Your chat.") }) },
  responses: {
    200: { content: { "application/json": { schema: z.object({ session: GuidedSessionView.nullable() }) } }, description: "The running or paused session, or null." },
    ...errorResponses({ 401: "Sign in first", 404: "Chat not found" }),
  },
});

const verbs: Array<{ verb: GuidedVerb; summary: string; conflict: string }> = [
  { verb: "advance", summary: "Move to the next step (the last step finishes the session)", conflict: "Paused or already ended" },
  { verb: "back", summary: "Go back one step", conflict: "Paused, ended, or already on step 1" },
  { verb: "restart", summary: "Start over from step 1", conflict: "Paused or already ended" },
  { verb: "pause", summary: "Pause the session", conflict: "Not running" },
  { verb: "resume", summary: "Resume a paused session", conflict: "Not paused" },
  { verb: "cancel", summary: "Stop the session for good", conflict: "Already ended" },
];

for (const { verb, summary, conflict } of verbs) {
  const route = createRoute({
    method: "post", path: `/{id}/${verb}`, tags: ["Guided sessions"], summary, middleware: [requireAuth] as const,
    request: { params: idParamSchema("id", "guided-example123") },
    responses: {
      200: { content: { "application/json": { schema: GuidedSessionView } }, description: "The session after the change." },
      ...errorResponses({ 401: "Sign in first", 404: "Session not found (or not yours)", 409: conflict }),
    },
  });
  guidedSessionsRoutes.openapi(route, (c) => respond(c, changeGuidedSession(c.get("person"), c.req.valid("param").id, verb)));
}

guidedSessionsRoutes.openapi(startRoute, (c) => {
  const body = c.req.valid("json");
  const result = body.session_id !== undefined
    ? startDeclaredGuidedSession(c.get("person"), { conversationId: body.conversation_id, packageId: body.package_id, sessionId: body.session_id })
    : startGuidedSession(c.get("person"), { conversationId: body.conversation_id, packageId: body.package_id, title: body.title ?? "", steps: body.steps ?? [] });
  if (!result.ok) return respond(c, result);
  return c.json(result.value, 201);
});

guidedSessionsRoutes.openapi(currentRoute, (c) => {
  const result = currentGuidedFor(c.get("person"), c.req.valid("query").conversation_id);
  if (!result.ok) return respond(c, result);
  return c.json({ session: result.value }, 200);
});
