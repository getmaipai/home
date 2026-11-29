// HOME-BROWSER-01 (docs/plans/hosted-browser-home-2026-11-29.md): `/api/browser/stack/*`, Home's forwarder for the shared Hosted browser page
// (`@maipai/ui` `StackBrowserPage`). The Stack owns the sessions and the browser; this stores nothing. Each route checks who is asking with the
// Stack section's gate (an adult owner or admin, on their own written screen), forwards the call to the matching `/stack/v1/browser/sessions` route,
// passes the Stack's status and sentence back as they are, and writes one audit line for a change (the person and the action, never an address or
// any page content). A session Home creates is always a person's (`driver: "person"`): a person at a Home screen is never the agent.
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireRole } from "@/middleware/auth";
import { sessionKeyOf } from "@/lib/adultLock";
import { laneOfPerson } from "@/lib/pictures/laneGate";
import { forwardToStack, refusalStatus, StackChoicesError, type Forwarded } from "@/lib/stackChoicesForward";
import type { PersonRow } from "@/types";

export const browserStackRoutes = apiRouter();

const BASE = "/stack/v1/browser/sessions";
const Any = z.record(z.string(), z.unknown());
const refusals = errorResponses({ 400: "The Stack refused the value (its sentence says why)", 401: "Not signed in", 403: "Adult owners and admins only", 404: "No such session", 409: "Not possible right now (the sentence says why)", 410: "The session ended", 503: "The engine is not answering" });
const ok = (description: string) => ({ 200: { content: { "application/json": { schema: Any } }, description }, ...refusals });
const idParam = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{5,39}$/).openapi({ param: { name: "id", in: "path" } }) });
const json = (schema: z.ZodTypeAny) => ({ required: true as const, content: { "application/json": { schema } } });
const NOT_ADULT = "Only an adult owner or admin can use the hosted browser.";
const OWN_SCREEN = "Open Settings on your own screen to use the hosted browser.";

/** The Stack section's gate: an adult owner or admin, on a person's own written screen (a paired device, a TV or a token is a shared surface). */
export function browserGate(c: Context): Response | null {
  if (laneOfPerson(c.get("person") as PersonRow) !== "adult") return c.json({ error: NOT_ADULT, code: "adult_only" }, 403);
  if (!sessionKeyOf(getCookie(c, "session"))) return c.json({ error: OWN_SCREEN, code: "own_screen_only" }, 403);
  return null;
}
const audit = (c: Context, what: string, status: number) => console.log(`[hosted-browser] ${what} person=${(c.get("person") as PersonRow).id} status=${status}`);

async function pass(c: Context, what: string, call: () => Promise<Forwarded>): Promise<never> {
  const denied = browserGate(c);
  if (denied) return denied as never;
  try {
    const answer = await call();
    if (what !== "read") audit(c, what, answer.status);
    return c.json(answer.body as never, answer.status as never) as never;
  } catch (error) {
    if (error instanceof StackChoicesError) { if (what !== "read") audit(c, `${what} refused code=${error.code}`, refusalStatus(error)); return c.json({ error: error.message, code: error.code }, refusalStatus(error) as never) as never; }
    throw error;
  }
}
const path = (id: string, tail = "") => `${BASE}/${encodeURIComponent(id)}${tail}`;

browserStackRoutes.openapi(createRoute({ method: "get", path: "/sessions", tags: ["Browser"], summary: "Hosted browser sessions (the Stack's GET /stack/v1/browser/sessions)", middleware: [requireRole("owner", "admin")] as const, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "read", () => forwardToStack("GET", BASE)));

// Create: only the fields the page may set go on; `driver` is always the person.
const CreateBody = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{5,39}$/), egress: z.string().max(80).optional(), allow_hosts: z.array(z.string().max(253)).max(100).optional(), deny_hosts: z.array(z.string().max(253)).max(100).optional(), confirm: z.enum(["none", "all-actions"]).optional() }).strict();
type CreateSent = z.infer<typeof CreateBody>;
browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions", tags: ["Browser"], summary: "Start a hosted browser session for a person (the Stack's POST /stack/v1/browser/sessions, driver forced to person)", middleware: [requireRole("owner", "admin")] as const, request: { body: json(CreateBody) }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => { const sent = c.req.valid("json") as CreateSent; return pass(c, "create", () => forwardToStack("POST", BASE, { ...sent, driver: "person" })); });

browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions/{id}/handoff", tags: ["Browser"], summary: "A person takes control (the Stack's POST .../handoff)", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam, body: json(z.object({ reason: z.string().max(300) }).strict()) }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => { const { id } = c.req.valid("param"); const sent = c.req.valid("json"); return pass(c, "handoff", () => forwardToStack("POST", path(id, "/handoff"), sent)); });

browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions/{id}/resume", tags: ["Browser"], summary: "Control goes back to the agent (the Stack's POST .../resume)", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "resume", () => forwardToStack("POST", path(c.req.valid("param").id, "/resume"), {})));

browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions/{id}/approve", tags: ["Browser"], summary: "A person approves the held action (the Stack's POST .../approve)", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "approve", () => forwardToStack("POST", path(c.req.valid("param").id, "/approve"), {})));

browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions/{id}/refuse", tags: ["Browser"], summary: "A person refuses the held action (the Stack's POST .../refuse)", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "refuse", () => forwardToStack("POST", path(c.req.valid("param").id, "/refuse"), {})));

browserStackRoutes.openapi(createRoute({ method: "delete", path: "/sessions/{id}", tags: ["Browser"], summary: "Close a session (the Stack's DELETE /stack/v1/browser/sessions/{id})", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "close", () => forwardToStack("DELETE", path(c.req.valid("param").id))));

