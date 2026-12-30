// PREP-31: the progress read and its drill-down. Thin: every supplier checks the owner itself (lib/workStatus), so another person's work, a guest's and a
// thing that does not exist all read the same: not found.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { readCommandOutput } from "@/lib/codingOutputStore";
import { workStatus, workSteps } from "@/lib/workStatus";
import { requireAuth } from "@/middleware/auth";

export const workStatusRoutes = apiRouter();
const NOT_FOUND = "That is not there. It may have been deleted.";
const errors = errorResponses({ 400: "The request is not valid", 401: "Not signed in", 404: "Not found, or not yours" });
const ref = { kind: z.string().min(1).max(40), id: z.string().min(1).max(200) };

const statusR = createRoute({
  method: "get", path: "/", tags: ["Progress"], summary: "The progress of one piece of work: its goal, what waits for you, its tasks, helpers and results", middleware: [requireAuth] as const,
  request: { query: z.object({ ...ref, offset: z.coerce.number().int().min(0).optional(), filter: z.enum(["left", "done", "all"]).optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.record(z.string(), z.any()) } }, description: "A work-status record with one page of tasks." }, ...errors },
});
workStatusRoutes.openapi(statusR, (c) => {
  const { kind, id, offset, filter } = c.req.valid("query");
  const status = workStatus(c.get("person"), { kind, id }, { offset, filter });
  return status ? c.json(status, 200) : c.json({ error: NOT_FOUND }, 404);
});

const stepsR = createRoute({
  method: "get", path: "/steps", tags: ["Progress"], summary: "The steps under one task", middleware: [requireAuth] as const,
  request: { query: z.object({ ...ref, task: z.string().min(1).max(200) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ steps: z.array(z.record(z.string(), z.any())) }) } }, description: "Oldest first." }, ...errors },
});
workStatusRoutes.openapi(stepsR, (c) => {
  const { kind, id, task } = c.req.valid("query");
  const steps = workSteps(c.get("person"), { kind, id }, task);
  return steps ? c.json({ steps }, 200) : c.json({ error: NOT_FOUND }, 404);
});

const outputR = createRoute({
  method: "get", path: "/output", tags: ["Progress"], summary: "One page of a command's kept full output", middleware: [requireAuth] as const,
  request: { query: z.object({ ...ref, ref: z.string().min(1).max(80), offset: z.coerce.number().int().min(0).optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ text: z.string(), offset: z.number(), next_offset: z.number().nullable(), bytes: z.number() }) } }, description: "Plain text, 64 KB at a time." }, ...errors },
});
workStatusRoutes.openapi(outputR, (c) => {
  const { kind, id, ref: output, offset } = c.req.valid("query");
  // Only a coding session keeps command output; the supplier's own read is the owner check.
  const page = kind === "coding" && workStatus(c.get("person"), { kind, id }) ? readCommandOutput(id, output, offset) : null;
  return page ? c.json(page, 200) : c.json({ error: "That output is no longer kept." }, 404);
});
