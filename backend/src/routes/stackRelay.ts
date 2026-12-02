// STACK-RELAY-01: /api/stack/relay/*, the one generic relay from Home to the Stack's `/stack/v1/*` routes, for every Stack screen Home draws from the
// spec's screens.json (`@maipai/ui` kit pages over a `StackClient`). It knows no feature: a new Stack page needs no route here. It stores nothing; the
// Stack's own answers and refusal sentences pass through unchanged. Home adds only who may ask (an adult owner or admin on their own screen) and one audit
// line for any change (person, method, path, never a body). The Stack's own sign-in, app keys, helper and download-token routes are never relayed.
import type { Context } from "hono";
import { apiRouter } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { browserGate } from "@/routes/browserStack";
import { forwardToStack, refusalStatus, StackChoicesError } from "@/lib/stackChoicesForward";
import type { PersonRow } from "@/types";

export const stackRelayRoutes = apiRouter();

const BASE = "/api/stack/relay";
/** First path segments that stay with the Stack's own admin page: the admin account, its network exposure, app keys, the helper and download tokens. */
export const NEVER_RELAYED: ReadonlySet<string> = new Set(["admin", "admin-access", "app-keys", "helper", "downloads", "events"]);
const SEGMENT = /^[A-Za-z0-9._~-]{1,160}$/;

/** The Stack path for a relay tail, or null when it is not one Home may pass on. Exported for the test. */
export function relayTarget(tail: string): string | null {
  const [path = "", query] = tail.split("?", 2) as [string, string | undefined];
  const segments = path.split("/").filter((s) => s !== "");
  if (segments.length === 0 || segments.some((s) => s === "." || s === ".." || !SEGMENT.test(s))) return null;
  if (NEVER_RELAYED.has(segments[0]!.toLowerCase())) return null;
  return `/stack/v1/${segments.join("/")}${query ? `?${query}` : ""}`;
}

stackRelayRoutes.use("*", requireRole("owner", "admin"));
stackRelayRoutes.all("/*", async (c: Context) => {
  const denied = browserGate(c);
  if (denied) return denied;
  const url = new URL(c.req.url);
  const tail = (url.pathname.startsWith(BASE) ? url.pathname.slice(BASE.length) : "").replace(/^\/+/, "");
  const method = c.req.method.toUpperCase();
  const target = relayTarget(`${tail}${url.search}`);
  if (!target || !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return c.json({ error: "That is not a Stack call Home passes on. Reload the page and try again.", code: "not_found" }, 404);
  const person = (c.get("person") as PersonRow).id;
  const change = method !== "GET";
  let body: unknown;
  if (change) { try { body = await c.req.json(); } catch { body = {}; } }
  try {
    const answer = await forwardToStack(method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE", target, change && method !== "DELETE" ? body : undefined);
    if (change) console.log(`[stack-relay] ${method} ${target.split("?")[0]} person=${person} status=${answer.status}`);
    return c.json(answer.body as never, answer.status as never);
  } catch (error) {
    if (error instanceof StackChoicesError) { if (change) console.log(`[stack-relay] ${method} ${target.split("?")[0]} refused code=${error.code} person=${person}`); return c.json({ error: error.message, code: error.code }, refusalStatus(error) as never); }
    throw error;
  }
});
