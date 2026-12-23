// HOME-08: the notes review queue over HTTP. Session sign-in only (requireAuth turns a scoped API key away), so the read-only
// notes key and robots never reach an Accept. Accept applies through the editor's hash-checked save (lib/notes/proposals.ts).
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { acceptProposal, listProposals, rejectProposal } from "@/lib/notes/proposals";

export const notesProposalsRoutes = apiRouter();

const ProposalSchema = z.object({
  id: z.string().describe("The suggestion's id"),
  note_id: z.string().nullable().describe("The note it is about, or null when that note is gone"),
  note_title: z.string().describe("The note's title"),
  scope: z.enum(["person", "household"]).describe("Whose vault holds the note"),
  summary: z.string().describe("One line on what the suggestion changes"),
  author_name: z.string().describe("Who or what made the suggestion"),
  status: z.enum(["pending", "stale"]).describe("stale means the note changed after the suggestion was made"),
  created_at: z.string().describe("When it was made, ISO 8601"),
  current_body: z.string().describe("The note's text now, without front matter"),
  proposed_body: z.string().describe("The suggested new text"),
  changed: z.boolean().describe("True when the note changed since the suggestion, so it can no longer be accepted"),
  can_accept: z.boolean().describe("False for a household note when this person is not an admin, or when the note changed"),
});

const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Notes"],
  summary: "List note suggestions waiting for review",
  description: "Your own pending suggestions, plus the household ones for an admin. At most 50, newest first.",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ proposals: z.array(ProposalSchema) }) } }, description: "Suggestions waiting for a decision." },
    ...errorResponses({ 401: "Sign in first", 403: "Notes are not available for this person" }),
  },
});
notesProposalsRoutes.openapi(listRoute, (c) => {
  const result = listProposals(c.get("person"));
  if (!result.ok) return c.json({ error: result.error }, result.status as 403);
  return c.json({ proposals: result.value }, 200);
});

const acceptRoute = createRoute({
  method: "post",
  path: "/{id}/accept",
  tags: ["Notes"],
  summary: "Accept a note suggestion",
  description: "Applies the suggestion through the editor's save path: one commit, one undo receipt, one audit row. If the note changed since the suggestion was made, nothing is applied and the answer is 409.",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "proposal-a1b2c3") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ id: z.string(), hash: z.string().describe("The note's new sha256 hex digest") }) } }, description: "Applied." },
    ...errorResponses({ 401: "Sign in first", 403: "Notes are not available, the note is read only, or a household note needs an admin", 404: "Suggestion not found", 409: "The note changed since the suggestion, or it was already decided", 500: "The note could not be written" }),
  },
});
notesProposalsRoutes.openapi(acceptRoute, (c) => {
  const result = acceptProposal(c.get("person"), c.req.valid("param").id);
  if (!result.ok) return c.json({ error: result.error }, result.status as 403 | 404 | 409 | 500);
  return c.json(result.value, 200);
});

const rejectRoute = createRoute({
  method: "post",
  path: "/{id}/reject",
  tags: ["Notes"],
  summary: "Reject a note suggestion",
  description: "Drops the suggestion. The note is not touched.",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "proposal-a1b2c3") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ id: z.string() }) } }, description: "Rejected." },
    ...errorResponses({ 401: "Sign in first", 403: "Notes are not available for this person", 404: "Suggestion not found", 409: "It was already decided" }),
  },
});
notesProposalsRoutes.openapi(rejectRoute, (c) => {
  const result = rejectProposal(c.get("person"), c.req.valid("param").id);
  if (!result.ok) return c.json({ error: result.error }, result.status as 403 | 404 | 409);
  return c.json(result.value, 200);
});
