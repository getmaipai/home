// STACK-SELFUPDATE-HOME-01: `/api/stack/self-update/*`, Home's forwarder for the Stack's own update screen (`@maipai/ui` `StackSelfUpdate`, screen
// `stack-version` in the spec's screens.json). The Stack owns the version, the check, the update and the go-back; this stores nothing and knows no record
// shape. Home adds only who may ask (an adult owner or admin on their own written screen, as the other Stack Maintain pages). The tail is the Stack's own
// `/stack/v1/self-update` path, so only a closed list goes through, and one audit line (the person and the action, never a body) is written for a change.
import type { Context } from "hono";
import { apiRouter } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { browserGate } from "@/routes/browserStack";
import { forwardToStack, refusalStatus, StackChoicesError } from "@/lib/stackChoicesForward";
import type { PersonRow } from "@/types";

export const selfUpdateStackRoutes = apiRouter();

const BASE = "/api/stack/self-update";
const ALLOWED: ReadonlyArray<{ method: "GET" | "POST"; tail: string }> = [
  { method: "GET", tail: "" }, { method: "POST", tail: "check" }, { method: "POST", tail: "apply" }, { method: "POST", tail: "rollback" },
];

selfUpdateStackRoutes.use("*", requireRole("owner", "admin"));
selfUpdateStackRoutes.all("/*", async (c: Context) => {
  const denied = browserGate(c);
  if (denied) return denied;
  const url = new URL(c.req.url);
  const tail = url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length).replace(/^\/+/, "") : "";
  const method = c.req.method.toUpperCase();
  if (!ALLOWED.some((rule) => rule.method === method && rule.tail === tail)) return c.json({ error: "That is not a Stack update call. Reload the page and try again.", code: "not_found" }, 404);
  let body: unknown;
  if (method === "POST") { try { body = await c.req.json(); } catch { body = {}; } }
  const person = (c.get("person") as PersonRow).id;
  try {
    const answer = await forwardToStack(method as "GET" | "POST", `/stack/v1/self-update${tail ? `/${tail}` : ""}${url.search}`, body);
    if (method === "POST") console.log(`[stack-self-update] ${tail} person=${person} status=${answer.status}`);
    return c.json(answer.body as never, answer.status as never);
  } catch (error) {
    if (error instanceof StackChoicesError) { if (method === "POST") console.log(`[stack-self-update] ${tail} refused code=${error.code} person=${person}`); return c.json({ error: error.message, code: error.code }, refusalStatus(error) as never); }
    throw error;
  }
});
