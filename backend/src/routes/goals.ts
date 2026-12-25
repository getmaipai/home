import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, respond } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { listReviewNotes } from "@/lib/goalReviewNotes";
import {
  GOAL_MAX, GOAL_PRACTICE_MAX, GOAL_STATUSES, GOAL_TITLE_MAX, GOAL_WHY_MAX,
  createGoal, deleteGoal, listGoalReviews, listGoals, markPracticeDone, restoreGoal, startGoalReview, undoPracticeToday, updateGoal,
} from "@/lib/goalStore";

// HOME-09: goals with a guided review and a daily practice. lib/goalStore.ts holds every rule; this is the HTTP edge. A goal is its
// person's alone (anyone else, an admin too, gets 404); a child or guest has no goals (403).
export const goalsRoutes = apiRouter();

const Status = z.enum(GOAL_STATUSES).describe("active, paused or done.");
const GoalView = z.object({
  id: z.string(), title: z.string(), why: z.string(), target_date: z.string().nullable(), practice: z.string().nullable(), practice_time: z.string().nullable(), status: Status,
  nudge: z.boolean().describe("A daily nudge is set up for the practice (adults only)."),
  streak: z.number().int().describe("Days in a row ending today or yesterday. 0 when a day went by with no mark."),
  done_today: z.boolean(), review_count: z.number().int(), last_review_at: z.string().nullable(),
  provenance: z.string(), created_at: z.string(), updated_at: z.string(),
}).describe("One goal.");
const Fields = {
  title: z.string().describe(`Up to ${GOAL_TITLE_MAX} characters.`),
  why: z.string().describe(`One sentence, up to ${GOAL_WHY_MAX} characters.`),
  target_date: z.string().nullable().optional().describe("YYYY-MM-DD."),
  practice: z.string().nullable().optional().describe(`One line, up to ${GOAL_PRACTICE_MAX} characters.`),
  practice_time: z.string().nullable().optional().describe("HH:MM, 24 hour. A time needs a practice."),
};
const Params = z.object({ id: z.string().describe("The goal's id.").openapi({ example: "goal-a1b2c3d4e5" }) });
const body = <T extends z.ZodTypeAny>(schema: T) => ({ content: { "application/json": { schema } } });
const refusals = { 400: "A cap or a value is wrong (the answer says which, in plain words)", 401: "Sign in first", 403: "A child or guest has no goals", 404: "No such goal of yours" } as const;

const listRoute = createRoute({
  method: "get", path: "/", tags: ["Goals"], summary: "My goals", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(GoalView) } }, description: "My goals, oldest first." }, ...errorResponses({ 401: refusals[401], 403: refusals[403] }) },
});
goalsRoutes.openapi(listRoute, (c) => respond(c, listGoals(c.get("person"))));

const createRoute_ = createRoute({
  method: "post", path: "/", tags: ["Goals"], summary: `Add a goal (up to ${GOAL_MAX})`, middleware: [requireAuth] as const,
  request: { body: body(z.object(Fields)) },
  responses: { 201: { content: { "application/json": { schema: GoalView } }, description: "The new goal." }, ...errorResponses({ ...refusals }) },
});
goalsRoutes.openapi(createRoute_, (c) => respond(c, createGoal(c.get("person"), { ...c.req.valid("json"), source: "hub" }), 201));

const patchRoute = createRoute({
  method: "patch", path: "/{id}", tags: ["Goals"], summary: "Change a goal, or pause it, or mark it done", middleware: [requireAuth] as const,
  request: { params: Params, body: body(z.object({ title: Fields.title.optional(), why: Fields.why.optional(), target_date: Fields.target_date, practice: Fields.practice, practice_time: Fields.practice_time, status: Status.optional() })) },
  responses: { 200: { content: { "application/json": { schema: GoalView } }, description: "The goal after the change." }, ...errorResponses({ ...refusals }) },
});
goalsRoutes.openapi(patchRoute, (c) => respond(c, updateGoal(c.get("person"), c.req.valid("param").id, c.req.valid("json"))));

const deleteRoute = createRoute({
  method: "delete", path: "/{id}", tags: ["Goals"], summary: "Delete a goal (restore brings it back)", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: { content: { "application/json": { schema: z.object({ id: z.string() }) } }, description: "Deleted." }, ...errorResponses({ 401: refusals[401], 403: refusals[403], 404: refusals[404] }) },
});
goalsRoutes.openapi(deleteRoute, (c) => respond(c, deleteGoal(c.get("person"), c.req.valid("param").id)));

const restoreRoute = createRoute({
  method: "post", path: "/{id}/restore", tags: ["Goals"], summary: "Undo a goal delete", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: { content: { "application/json": { schema: GoalView } }, description: "The goal, back." }, ...errorResponses({ ...refusals }) },
});
goalsRoutes.openapi(restoreRoute, (c) => respond(c, restoreGoal(c.get("person"), c.req.valid("param").id)));

const doneRoute = createRoute({
  method: "post", path: "/{id}/practice/done", tags: ["Goals"], summary: "Done today: mark today's daily practice (twice in a day counts once)", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: { content: { "application/json": { schema: GoalView } }, description: "The goal with today's mark and the days in a row." }, ...errorResponses({ ...refusals }) },
});
goalsRoutes.openapi(doneRoute, (c) => respond(c, markPracticeDone(c.get("person"), c.req.valid("param").id)));

const undoRoute = createRoute({
  method: "delete", path: "/{id}/practice/today", tags: ["Goals"], summary: "Take back today's mark (Undo for Done today)", middleware: [requireAuth] as const, request: { params: Params },
  responses: { 200: { content: { "application/json": { schema: GoalView } }, description: "The goal without today's mark." }, ...errorResponses({ ...refusals }) },
});
goalsRoutes.openapi(undoRoute, (c) => respond(c, undoPracticeToday(c.get("person"), c.req.valid("param").id)));

const reviewRoute = createRoute({
  method: "post", path: "/{id}/review", tags: ["Goals"], summary: "Review this goal: starts a guided session in a chat of its own", middleware: [requireAuth] as const, request: { params: Params },
  responses: {
    201: { content: { "application/json": { schema: z.object({ review_id: z.string(), conversation_id: z.string().describe("The chat to open."), session_id: z.string(), ask: z.string().describe("The first line to send in that chat.") }) } }, description: "The review's chat and guided session (the open one when a review is already running)." },
    ...errorResponses({ ...refusals }),
  },
});
goalsRoutes.openapi(reviewRoute, (c) => respond(c, startGoalReview(c.get("person"), c.req.valid("param").id), 201));

const reviewsRoute = createRoute({
  method: "get", path: "/{id}/reviews", tags: ["Goals"], summary: "The goal's review notes, newest first", middleware: [requireAuth] as const, request: { params: Params },
  responses: {
    200: { content: { "application/json": { schema: z.array(z.object({ id: z.string(), created_at: z.string(), state: z.literal("saved"), answers: z.array(z.object({ title: z.string(), answer: z.string() })) })) } }, description: "One dated note per finished review." },
    ...errorResponses({ ...refusals }),
  },
});
goalsRoutes.openapi(reviewsRoute, (c) => respond(c, listGoalReviews(c.get("person"), c.req.valid("param").id)));

const reviewNotesRoute = createRoute({
  method: "get", path: "/{id}/review-notes", tags: ["Goals"], summary: "Your own notes, journal and log lines since this goal's last review (adults only, newest first, at most 50)", middleware: [requireAuth] as const, request: { params: Params },
  responses: {
    200: { content: { "application/json": { schema: z.object({ since: z.string().describe("Where the list starts: the last review, or 14 days back when there is none."), notes: z.array(z.object({ id: z.string(), kind: z.enum(["note", "journal", "log"]), date: z.string(), text: z.string() })) }) } }, description: "Display only; no model reads these." },
    ...errorResponses({ 401: refusals[401], 403: "Only adults see their notes in a review", 404: refusals[404] }),
  },
});
goalsRoutes.openapi(reviewNotesRoute, (c) => respond(c, listReviewNotes(c.get("person"), c.req.valid("param").id)));
