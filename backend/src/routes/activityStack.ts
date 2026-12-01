// ACTIVITY-HOME-01: /api/stack/activity/*, the forwarder for the Stack's Activity screen (`@maipai/ui` `StackActivityPage`, screen `activity` in the spec's
// screens.json). The Stack owns what it shows: running and waiting jobs, why each waits, the engines and the computer. This stores nothing and knows no job.
// Home adds only who may ask (an adult owner or admin on their own screen) and one audit line (the person, the action and the job id, never a body) for a
// pause, resume or stop. Home never sends the full-view headers, so a job made for an adult audience stays redacted here. Only the read and the three job
// controls pass through, to the Stack's own `/stack/v1/activity` and `/stack/v1/jobs/{id}` paths.
import type { Context } from "hono";
import { apiRouter } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { browserGate } from "@/routes/browserStack";
import { forwardToStack, refusalStatus, StackChoicesError } from "@/lib/stackChoicesForward";
import type { PersonRow } from "@/types";

export const activityStackRoutes = apiRouter();

const BASE = "/api/stack/activity";
const JOB = /^jobs\/([A-Za-z0-9._-]{1,120})(\/(pause|resume))?$/;

activityStackRoutes.use("*", requireRole("owner", "admin"));
activityStackRoutes.all("/*", async (c: Context) => {
  const denied = browserGate(c);
  if (denied) return denied;
  const url = new URL(c.req.url);
  const tail = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length).replace(/^\/+/, "") : "";
  const method = c.req.method.toUpperCase();
  const job = JOB.exec(tail);
  const read = method === "GET" && tail === "";
  const control = !!job && ((method === "POST" && !!job[3]) || (method === "DELETE" && !job[3]));
  if (!read && !control) return c.json({ error: "That is not a Stack activity call. Reload the page and try again.", code: "not_found" }, 404);
  const person = (c.get("person") as PersonRow).id;
  const path = read ? "/stack/v1/activity" : `/stack/v1/${tail}`;
  try {
    const answer = await forwardToStack(method as "GET" | "POST" | "DELETE", path, method === "POST" ? {} : undefined);
    if (!read) console.log(`[stack-activity] ${method} ${tail} person=${person} status=${answer.status}`);
    return c.json(answer.body as never, answer.status as never);
  } catch (error) {
    if (error instanceof StackChoicesError) { if (!read) console.log(`[stack-activity] ${method} ${tail} refused code=${error.code} person=${person}`); return c.json({ error: error.message, code: error.code }, refusalStatus(error) as never); }
    throw error;
  }
});
