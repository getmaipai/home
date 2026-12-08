// SCHEDULED-JOBS-01 part B: the signed-in adult's own scheduled and standing jobs over HTTP.
// Own rows only; the owner and admins also get a count of other people's jobs, never ids, titles or names (rule 6a).
// Only a known household adult (owner, admin, adult) may call any of these; children, teens and guests are refused.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOwnerOrAdminRole } from "@/wire";
import { jobSources } from "@/lib/accounts/scheduledJobsRegistry";
import { deleteJob, householdJobCounts, listScheduledJobs, pauseJob } from "@/lib/accounts/scheduledJobsPanel";
import { isAdultBand } from "@/lib/audience";

const REFUSED = { error: "Scheduled jobs are for adults signed in on their own profile." };
const isHouseholdAdult = (role: string): boolean => isOwnerOrAdminRole(role) || isAdultBand(role);

const JobRow = z.object({
  id: z.string(),
  kind: z.enum(["brief", "mail_trigger", "local_rule"]),
  title: z.string(),
  nextRun: z.string().nullable(),
  lastResult: z.enum(["never", "ok", "nothing_new", "failed"]),
  paused: z.boolean(),
});
const OkSchema = z.object({ ok: z.literal(true) });

const listRoute = createRoute({
  method: "get", path: "/", tags: ["ScheduledJobs"], summary: "List my scheduled jobs", middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ jobs: z.array(JobRow), others: z.number().nullable() }) } }, description: "Own jobs; others is a household count for the owner and admins, otherwise null." },
    ...errorResponses({ 401: "Sign in to see your jobs", 403: "Not available" }),
  },
});
const pauseRoute = createRoute({
  method: "post", path: "/{id}/pause", tags: ["ScheduledJobs"], summary: "Pause or resume one of my jobs", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }), body: { content: { "application/json": { schema: z.object({ paused: z.boolean() }) } } } },
  responses: {
    200: { content: { "application/json": { schema: OkSchema } }, description: "Paused or resumed." },
    ...errorResponses({ 401: "Sign in to change a job", 403: "Not available", 404: "No such job of yours" }),
  },
});
const deleteRoute = createRoute({
  method: "delete", path: "/{id}", tags: ["ScheduledJobs"], summary: "Delete one of my jobs", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().min(1) }) },
  responses: {
    200: { content: { "application/json": { schema: OkSchema } }, description: "Deleted." },
    ...errorResponses({ 401: "Sign in to delete a job", 403: "Not available", 404: "No such job of yours" }),
  },
});

export const scheduledJobsRoutes = apiRouter();

scheduledJobsRoutes.openapi(listRoute, (c) => {
  const person = c.get("person");
  if (!isHouseholdAdult(person.role)) return c.json(REFUSED, 403);
  const sources = jobSources();
  const jobs = listScheduledJobs(person.id, sources, new Date());
  // Counts only for the household view: total minus my own rows, never an id, title or person.
  const others = isOwnerOrAdminRole(person.role) ? Math.max(0, householdJobCounts(sources).total - jobs.length) : null;
  return c.json({ jobs, others }, 200);
});

scheduledJobsRoutes.openapi(pauseRoute, (c) => {
  const person = c.get("person");
  if (!isHouseholdAdult(person.role)) return c.json(REFUSED, 403);
  const result = pauseJob(person.id, c.req.valid("param").id, c.req.valid("json").paused, jobSources());
  return result.ok ? c.json({ ok: true as const }, 200) : c.json({ error: "No such job of yours. Refresh the list and try again." }, 404);
});

scheduledJobsRoutes.openapi(deleteRoute, (c) => {
  const person = c.get("person");
  if (!isHouseholdAdult(person.role)) return c.json(REFUSED, 403);
  const result = deleteJob(person.id, c.req.valid("param").id, jobSources());
  return result.ok ? c.json({ ok: true as const }, 200) : c.json({ error: "No such job of yours. Refresh the list and try again." }, 404);
});
