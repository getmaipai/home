// CHAT-22: the admin-only list of draft test cases built from reported replies,
// and the same list as a downloadable fixture file. Read-only: nothing here
// adds a case to a test suite.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOwnerOrAdmin } from "@/lib/access";
import { draftCases, FLAG_KINDS } from "@/lib/feedbackDraftCases";

export const feedbackDraftCaseRoutes = apiRouter();

const CaseSchema = z.object({
  id: z.string(), source: z.literal("feedback"), status: z.literal("draft"),
  kind: z.enum(FLAG_KINDS), kinds: z.array(z.enum(FLAG_KINDS)), band: z.enum(["adult", "teen", "child"]),
  prompt: z.string(), reply: z.string(), model: z.string().nullable(), date: z.string(), note: z.string().nullable(),
});
const DENIED = "Only the owner or an admin can see draft test cases. Ask the owner to change your role if you need access.";

const listRoute = createRoute({ method: "get", path: "/", tags: ["Feedback"], summary: "List draft test cases built from reported replies and thumbs-downs with a reason", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ cases: z.array(CaseSchema) }) } }, description: "Newest first, with no person name or id." }, ...errorResponses({ 401: "Sign in first", 403: "Only the owner or an admin can see draft test cases." }) } });
feedbackDraftCaseRoutes.openapi(listRoute, (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return c.json({ error: DENIED }, 403);
  return c.json({ cases: draftCases() }, 200);
});

const exportRoute = createRoute({ method: "get", path: "/export", tags: ["Feedback"], summary: "Download the draft test cases as a fixture file", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(CaseSchema) } }, description: "A JSON array of draft cases, sent as an attachment (Content-Disposition)." }, ...errorResponses({ 401: "Sign in first", 403: "Only the owner or an admin can see draft test cases." }) } });
feedbackDraftCaseRoutes.openapi(exportRoute, (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return c.json({ error: DENIED }, 403);
  c.header("Content-Disposition", `attachment; filename="draft-test-cases-${new Date().toISOString().slice(0, 10)}.json"`);
  return c.json(draftCases(), 200);
});
