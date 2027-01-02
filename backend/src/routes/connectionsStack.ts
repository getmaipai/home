// CONN-UI-03: `/api/connections/stack/*`, Home's forwarder for the shared Connections page (`@maipai/ui` `StackConnectionsPage`). The Stack owns the
// paired Homes, the MCP servers, the proxy routes and the rules; this stores nothing and knows no record shape. The one thing Home adds is who may ask:
// an adult owner or admin on their own written screen (the Stack section's gate, as the hosted browser). The path after the base is the Stack's own
// `/stack/v1/...` path, so only a closed list of prefixes goes through, and one audit line (the person and the action, never a body) is written for a change.
import type { Context } from "hono";
import { apiRouter } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { browserGate } from "@/routes/browserStack";
import { forwardToStack, refusalStatus, StackChoicesError } from "@/lib/stackChoicesForward";
import type { PersonRow } from "@/types";

export const connectionsStackRoutes = apiRouter();

const BASE = "/api/connections/stack";
/** The only Stack paths the page uses: proxy routes, rules, purposes and the dry run, and the connections list. */
const ALLOWED = [/^egress\/routes(\/[A-Za-z0-9_.-]{1,80}(\/(pause|resume|test))?)?$/, /^egress\/rules$/, /^egress\/purposes$/, /^egress\/resolve$/, /^connections(\/[A-Za-z0-9_.-]{1,80}(\/(pause|resume|test))?)?$/, /^youtube\/exits$/];
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

connectionsStackRoutes.use("*", requireRole("owner", "admin"));
connectionsStackRoutes.all("/*", async (c: Context) => {
  const denied = browserGate(c);
  if (denied) return denied;
  const url = new URL(c.req.url);
  const tail = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length).replace(/^\/+/, "") : "";
  const method = c.req.method.toUpperCase();
  if (!METHODS.has(method) || !ALLOWED.some((pattern) => pattern.test(tail))) return c.json({ error: "That is not a connections call. Reload the page and try again.", code: "not_found" }, 404);
  let body: unknown;
  if (method !== "GET" && method !== "DELETE") { try { body = await c.req.json(); } catch { body = {}; } }
  const person = (c.get("person") as PersonRow).id;
  try {
    const answer = await forwardToStack(method as Method, `/stack/v1/${tail}${url.search}`, body);
    if (method !== "GET") console.log(`[connections-stack] ${method} ${tail.split("/").map((part, i) => (i === 1 && tail.startsWith("connections") ? ":id" : part)).join("/")} person=${person} status=${answer.status}`);
    return c.json(answer.body as never, answer.status as never);
  } catch (error) {
    if (error instanceof StackChoicesError) { if (method !== "GET") console.log(`[connections-stack] ${method} refused code=${error.code} person=${person}`); return c.json({ error: error.message, code: error.code }, refusalStatus(error) as never); }
    throw error;
  }
});
