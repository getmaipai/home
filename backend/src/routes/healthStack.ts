// NEEDS-ATTENTION-HOME-01: /api/stack/health/*, the forwarder for the Stack's needs-attention list (`@maipai/ui` `StackHealthPage`, screen `health` in the
// spec's screens.json). The Stack owns every item, its severity, its one fix and the snooze; this stores nothing and knows no item. Home adds only who may
// ask (an adult owner or admin) and one audit line (the person, the action and the item code, never a body) for a fix or a snooze. Only the list, a fix and
// a snooze pass through, to the Stack's own `/stack/v1/health` paths.
import type { Context } from "hono";
import { apiRouter } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { browserGate } from "@/routes/browserStack";
import { forwardToStack, refusalStatus, StackChoicesError } from "@/lib/stackChoicesForward";
import type { PersonRow } from "@/types";

export const healthStackRoutes = apiRouter();

const BASE = "/api/stack/health";
const ACTION = /^[A-Za-z0-9._-]{1,120}\/(fix|snooze)$/;

healthStackRoutes.use("*", requireRole("owner", "admin"));
healthStackRoutes.all("/*", async (c: Context) => {
  const denied = browserGate(c);
  if (denied) return denied;
  const url = new URL(c.req.url);
  const tail = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length).replace(/^\/+/, "") : "";
  const method = c.req.method.toUpperCase();
  const allowed = (method === "GET" && tail === "") || (method === "POST" && ACTION.test(tail));
  if (!allowed) return c.json({ error: "That is not a Stack health call. Reload the page and try again.", code: "not_found" }, 404);
  const person = (c.get("person") as PersonRow).id;
  try {
    const answer = await forwardToStack(method as "GET" | "POST", `/stack/v1/health${tail ? `/${tail}` : ""}`, method === "POST" ? {} : undefined);
    if (method === "POST") console.log(`[stack-health] ${tail} person=${person} status=${answer.status}`);
    return c.json(answer.body as never, answer.status as never);
  } catch (error) {
    if (error instanceof StackChoicesError) { if (method === "POST") console.log(`[stack-health] ${tail} refused code=${error.code} person=${person}`); return c.json({ error: error.message, code: error.code }, refusalStatus(error) as never); }
    throw error;
  }
});
