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
import { upgradeWebSocket } from "hono/bun";
import { getStackUrl } from "@/lib/stackEngine";
import { homeViewToken, HOME_TOKEN_HEADER } from "@/lib/stack/homeViewToken";
import { MediaRelayGate, IDLE_MS, InputLimiter, inputAllowed, stateAllowed, OnePerPerson, sameHostOrigin, upstreamAddress } from "@/lib/browserRelay";
import { BrowserTelemetryLog, RelayCounters, kindOfFrame, sanitizeTelemetry } from "@/lib/browserTelemetry";
import { classDir } from "@/lib/paths";
import { join } from "node:path";
import { browserSessionPerson, rememberBrowserSessionPerson } from "@/lib/stack/browserEvents";
import { isOwnerOrAdmin } from "@/lib/access";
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
/** An adult who is not an owner or admin may reach only the sessions Home recorded as theirs (an agent session they started). Another person's is 403. */
export function ownSessionGate(c: Context, id: string): Response | null {
  const person = c.get("person") as PersonRow;
  if (isOwnerOrAdmin(person)) return null;
  if (browserSessionPerson(id) === person.id) return null;
  return c.json({ error: "That browser session belongs to someone else.", code: "not_your_session" }, 403);
}
const audit = (c: Context, what: string, status: number) => console.log(`[hosted-browser] ${what} person=${(c.get("person") as PersonRow).id} status=${status}`);

async function pass(c: Context, what: string, call: () => Promise<Forwarded>, sessionId?: string): Promise<never> {
  const denied = browserGate(c) ?? (sessionId === "*" ? null : sessionId === undefined ? (isOwnerOrAdmin(c.get("person") as PersonRow) ? null : c.json({ error: NOT_ADULT, code: "adult_only" }, 403)) : ownSessionGate(c, sessionId));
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

browserStackRoutes.openapi(createRoute({ method: "get", path: "/sessions", tags: ["Browser"], summary: "Hosted browser sessions (the Stack's GET /stack/v1/browser/sessions)", middleware: [requireRole("owner", "admin", "adult")] as const, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "read", async () => {
    const answer = await forwardToStack("GET", BASE);
    const person = c.get("person") as PersonRow;
    if (isOwnerOrAdmin(person)) return answer;
    const rows = ((answer.body as { sessions?: Array<{ id?: unknown }> }).sessions ?? []).filter((row) => typeof row.id === "string" && browserSessionPerson(row.id) === person.id);
    return { ...answer, body: { ...(answer.body as object), sessions: rows } };
  }, "*"));

// The same before any session exists (a blank new tab): common sites only. Registered ahead of the `{id}` routes.
browserStackRoutes.openapi(createRoute({ method: "get", path: "/sessions/suggest", tags: ["Browser"], summary: "Common sites that complete what is typed, with no session open (the Stack's GET .../sessions/suggest)", middleware: [requireRole("owner", "admin")] as const, request: { query: z.object({ q: z.string().max(200), profile: z.string().max(40).optional() }) }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "read", () => { const { q, profile } = c.req.valid("query"); return forwardToStack("GET", `${BASE}/suggest?q=${encodeURIComponent(q)}${profile ? `&profile=${encodeURIComponent(profile)}` : ""}`); }));

// Address suggestions while a person types (the Stack owns the visited list). A read: no audit line, and the typed text is never logged here.
browserStackRoutes.openapi(createRoute({ method: "get", path: "/sessions/{id}/suggest", tags: ["Browser"], summary: "Addresses that complete what is typed (the Stack's GET .../suggest)", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam, query: z.object({ q: z.string().max(200) }) }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "read", () => forwardToStack("GET", `${path(c.req.valid("param").id, "/suggest")}?q=${encodeURIComponent(c.req.valid("query").q)}`)));

// The connections a session can start on: the Stack's proxy routes (name, exit hint, state) and which one its rules pick for a browser session
// when none is named. `direct` is always a choice and is the page's own word, so it is not in this list.
type RouteRow = { name?: unknown; exit_hint?: unknown; state?: unknown; paused?: unknown };
browserStackRoutes.openapi(createRoute({ method: "get", path: "/connections", tags: ["Browser"], summary: "Connections a browser session can start on (the Stack's egress routes and its default for a browser session)", middleware: [requireRole("owner", "admin")] as const, responses: ok("The routes and the default.") }),
  (c) => pass(c, "read", async () => {
    const routes = await forwardToStack("GET", "/stack/v1/egress/routes");
    const resolved = await forwardToStack("GET", "/stack/v1/egress/resolve?purpose=browser.session").catch(() => null);
    const rows = ((routes.body as { routes?: RouteRow[] }).routes ?? []).map((row) => ({ name: String(row.name ?? ""), exit_hint: String(row.exit_hint ?? ""), state: String(row.state ?? "unknown"), paused: row.paused === true })).filter((row) => row.name !== "");
    const chosen = resolved?.body as { route?: unknown; state?: unknown } | undefined;
    return { status: 200, body: { default: { route: typeof chosen?.route === "string" ? chosen.route : "direct", state: typeof chosen?.state === "string" ? chosen.state : "direct" }, routes: rows } };
  }));

// Create: only the fields the page may set go on; `driver` is always the person.
const CreateBody = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{5,39}$/), egress: z.string().max(80).optional(), allow_hosts: z.array(z.string().max(253)).max(100).optional(), deny_hosts: z.array(z.string().max(253)).max(100).optional(), confirm: z.enum(["none", "all-actions"]).optional() }).strict();
type CreateSent = z.infer<typeof CreateBody>;
browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions", tags: ["Browser"], summary: "Start a hosted browser session for a person (the Stack's POST /stack/v1/browser/sessions, driver forced to person)", middleware: [requireRole("owner", "admin")] as const, request: { body: json(CreateBody) }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => { const sent = c.req.valid("json") as CreateSent; return pass(c, "create", async () => { const answer = await forwardToStack("POST", BASE, { ...sent, driver: "person" }); if (answer.status < 300) rememberBrowserSessionPerson(sent.id, (c.get("person") as PersonRow).id); return answer; }); });

browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions/{id}/handoff", tags: ["Browser"], summary: "A person takes control (the Stack's POST .../handoff)", middleware: [requireRole("owner", "admin", "adult")] as const, request: { params: idParam, body: json(z.object({ reason: z.string().max(300) }).strict()) }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => { const { id } = c.req.valid("param"); const sent = c.req.valid("json"); return pass(c, "handoff", () => forwardToStack("POST", path(id, "/handoff"), sent), id); });

browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions/{id}/resume", tags: ["Browser"], summary: "Control goes back to the agent (the Stack's POST .../resume)", middleware: [requireRole("owner", "admin", "adult")] as const, request: { params: idParam }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "resume", () => forwardToStack("POST", path(c.req.valid("param").id, "/resume"), {}), c.req.valid("param").id));

browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions/{id}/approve", tags: ["Browser"], summary: "A person approves the held action (the Stack's POST .../approve)", middleware: [requireRole("owner", "admin", "adult")] as const, request: { params: idParam }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "approve", () => forwardToStack("POST", path(c.req.valid("param").id, "/approve"), {}), c.req.valid("param").id));

browserStackRoutes.openapi(createRoute({ method: "post", path: "/sessions/{id}/refuse", tags: ["Browser"], summary: "A person refuses the held action (the Stack's POST .../refuse)", middleware: [requireRole("owner", "admin", "adult")] as const, request: { params: idParam }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "refuse", () => forwardToStack("POST", path(c.req.valid("param").id, "/refuse"), {}), c.req.valid("param").id));

browserStackRoutes.openapi(createRoute({ method: "delete", path: "/sessions/{id}", tags: ["Browser"], summary: "Close a session (the Stack's DELETE /stack/v1/browser/sessions/{id})", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "close", () => forwardToStack("DELETE", path(c.req.valid("param").id))));


// HOME-BROWSER-02: the live picture and a person's input. The page connects here with its session cookie (the same sign-in every Home route uses);
// Home opens the Stack's viewer socket with Home's own token and passes frames down and the small closed set of input messages up. The rules
// (sizes, rate, backpressure, one socket per person, idle close) are in lib/browserRelay.ts. Nothing that crosses is stored or logged.
const viewers = new OnePerPerson();

// BROWSER-18: numbers about the picture, kept for diagnosis (lib/browserTelemetry.ts). The page posts one sample every 5 s while a session plays; the relay adds
// its own counts for each open socket. The last 200 rows are in `<data>/logs/browser-telemetry.jsonl`. Numbers and short words only.
export const browserTelemetry = new BrowserTelemetryLog(() => join(classDir("logs"), "browser-telemetry.jsonl"), 200);
browserTelemetry.load();
browserStackRoutes.post("/telemetry",
  requireRole("owner", "admin"),
  async (c) => {
    const denied = browserGate(c);
    if (denied) return denied;
    const text = await c.req.text();
    if (text.length > 2048) return c.json({ error: "That report is too large.", code: "too_large" }, 413);
    let parsed: unknown = null;
    try { parsed = JSON.parse(text); } catch { /* falls through to the refusal */ }
    const clean = sanitizeTelemetry(parsed);
    if (clean === null) return c.json({ error: "That is not a picture report.", code: "bad_report" }, 400);
    browserTelemetry.add({ kind: "page", at: Date.now(), data: clean });
    return c.json({ ok: true });
  });
browserStackRoutes.get("/sessions/:id/stream",
  requireRole("owner", "admin", "adult"),
  async (c, next) => {
    if (!/^[a-z0-9][a-z0-9-]{5,39}$/.test(c.req.param("id"))) return c.json({ error: "That is not a browser session id.", code: "bad_id" }, 404);
    const denied = browserGate(c) ?? ownSessionGate(c, c.req.param("id"));
    if (denied) return denied;
    if (!sameHostOrigin(c.req.header("origin"), c.req.header("host"))) return c.json({ error: "This page may not open the browser viewer. Open it from Home.", code: "origin_not_allowed" }, 403);
    return next();
  },
  upgradeWebSocket((c) => {
    const id = c.req.param("id") ?? "";
    const personId = (c.get("person") as PersonRow).id;
    const limiter = new InputLimiter();
    const media = new MediaRelayGate();
    const counters = new RelayCounters();
    let reporter: ReturnType<typeof setInterval> | null = null;
    let reportedAt = Date.now();
    let upstream: WebSocket | null = null;
    let page: { close(code?: number, reason?: string): void; send(data: string | ArrayBuffer | Uint8Array): void; raw?: { getBufferedAmount?: () => number } } | null = null;
    let ended = false;
    let idle: ReturnType<typeof setTimeout> | null = null;
    let release: () => void = () => undefined;
    const end = (reason: string): void => {
      if (ended) return;
      ended = true;
      if (idle) clearTimeout(idle);
      if (reporter) clearInterval(reporter);
      release();
      try { upstream?.close(); } catch { /* already gone */ }
      try { page?.close(1000, reason); } catch { /* already gone */ }
    };
    const touch = (): void => { if (idle) clearTimeout(idle); idle = setTimeout(() => end("idle"), IDLE_MS); };
    return {
      async onOpen(_event, ws) {
        page = ws as never;
        release = viewers.claim(personId, () => end("replaced"));
        touch();
        const base = getStackUrl();
        const token = await homeViewToken().catch(() => null);
        if (!base || !token) { end("no_stack"); return; }
        try {
          upstream = new WebSocket(upstreamAddress(base, id), { headers: { [HOME_TOKEN_HEADER]: token } } as never);
        } catch { end("unreachable"); return; }
        reportedAt = Date.now();
        reporter = setInterval(() => { const now = Date.now(); const out = counters.report(now - reportedAt); reportedAt = now; if (out.passedFrames > 0 || out.droppedVideo + out.droppedJpeg + out.droppedAudio > 0) browserTelemetry.add({ kind: "relay", at: now, data: { session: id, ...out } }); }, 5000);
        upstream.binaryType = "arraybuffer";
        upstream.onmessage = (message) => {
          if (ended || page === null) return;
          touch();
          const data = message.data;
          if (typeof data === "string") { if (stateAllowed(data)) page.send(data); return; }
          const bytes = data as ArrayBuffer;
          const behind = page.raw?.getBufferedAmount?.() ?? 0;
          const kind = kindOfFrame(new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength)));
          counters.behind(behind);
          if (media.allow(bytes, behind)) { counters.passed(bytes.byteLength, kind); page.send(bytes); } else counters.dropped(kind);
        };
        upstream.onclose = () => end("closed");
        upstream.onerror = () => end("unreachable");
      },
      onMessage(event) {
        if (ended || typeof event.data !== "string") return;
        touch();
        if (!inputAllowed(event.data) || !limiter.allow()) return;
        if (upstream && upstream.readyState === WebSocket.OPEN) upstream.send(event.data);
      },
      onClose() { end("closed"); },
    };
  }),
);
