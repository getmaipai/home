// Rule 12 step 9 prep: admin-only status and one bounded batch for the coding transcript move. Counts only, never message content.
// GET reads and writes nothing. POST runs one batch only while the shadow period is on; while it is off it says so and nothing runs.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOwnerOrAdmin } from "@/lib/access";
import { codeTranscriptShadow } from "@/lib/codingTranscriptImport";
import { MAX_MOVE_BATCH, recentTranscriptMoveAudit, runTranscriptMove, transcriptMoveCounts } from "@/lib/codingTranscriptMove";

export const codingTranscriptMoveRoutes = apiRouter();
const REFUSAL = "Only the owner or an admin can read or run the transcript move. Ask the owner to change your role if you need access.";

const Session = z.object({ sessionId: z.string(), messages: z.number(), expectedTurns: z.number(), turns: z.number(), matching: z.number(), tailMissing: z.number(), mismatched: z.number() });
const Report = z.object({
  shadow: z.boolean().describe("True while the shadow period is on."),
  sessionsSeen: z.number(), messages: z.number(), expectedTurns: z.number(), turns: z.number(), matching: z.number(), tailMissing: z.number(), mismatched: z.number(),
  partsBytes: z.number(), sourceChecksum: z.string(), expectedChecksum: z.string(), storedChecksum: z.string(),
  sourceTextChecksum: z.string().describe("Independent check: sha256 over text derived straight from the stored parts, text-only turns."), storedTextChecksum: z.string(),
  textTurnsCompared: z.number(), nonTextTurnsCounted: z.number().describe("Turns with tool or image parts: counted, not compared."), textMismatched: z.number(),
  sessions: z.array(Session), nextAfter: z.string().nullable().describe("Pass as `after` to read the next page; null at the end."),
  audit: z.array(z.object({ id: z.string(), at: z.string(), decision: z.string(), line: z.string() })).describe("The newest transcript-move audit rows: the counts each run or undo recorded."),
});
const page = z.object({ after: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(MAX_MOVE_BATCH).optional() });

const countsR = createRoute({
  method: "get", path: "/transcript-move", tags: ["Code"], summary: "Compare coding transcripts with their conversation turns, counts only (owner or admin)", middleware: [requireAuth] as const,
  request: { query: page },
  responses: { 200: { content: { "application/json": { schema: Report } }, description: "Read-only. Per session: messages, turns, matching, tail missing, mismatched." }, ...errorResponses({ 401: "Not signed in", 403: "Only the owner or an admin" }) },
});
codingTranscriptMoveRoutes.openapi(countsR, (c) => {
  const person = c.get("person");
  if (!isOwnerOrAdmin(person)) return c.json({ error: REFUSAL }, 403);
  const q = c.req.valid("query");
  return c.json({ shadow: codeTranscriptShadow(), ...transcriptMoveCounts({ after: q.after, limit: q.limit }), audit: recentTranscriptMoveAudit(20) }, 200);
});

const Run = z.object({
  ran: z.boolean(), reason: z.string().optional(), textEqual: z.boolean(), sourceTextChecksum: z.string(), textMismatches: z.number(), sessionsSeen: z.number(), sessionsImported: z.number(), messages: z.number(), turnsBefore: z.number(), turnsAfter: z.number(),
  sourceChecksum: z.string(), storedChecksumBefore: z.string(), storedChecksumAfter: z.string(), expectedChecksum: z.string(), mismatches: z.number(), tailMissing: z.number(), errors: z.number(),
  nextAfter: z.string().nullable(), auditId: z.string().nullable(),
});
const runR = createRoute({
  method: "post", path: "/transcript-move", tags: ["Code"], summary: "Run one bounded batch of the transcript move while the shadow period is on (owner or admin)", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: page } }, required: false } },
  responses: { 200: { content: { "application/json": { schema: Run } }, description: "ran=false with a plain reason when the shadow period is off. Otherwise the batch counts; the same counts are written as one audit row." }, ...errorResponses({ 401: "Not signed in", 403: "Only the owner or an admin" }) },
});
codingTranscriptMoveRoutes.openapi(runR, async (c) => {
  const person = c.get("person");
  if (!isOwnerOrAdmin(person)) return c.json({ error: REFUSAL }, 403);
  const body = await c.req.json().catch(() => ({}));
  const parsed = page.safeParse(body ?? {});
  const opts = parsed.success ? parsed.data : {};
  return c.json(runTranscriptMove(person, opts), 200);
});
