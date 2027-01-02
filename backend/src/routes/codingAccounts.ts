// /api/code/accounts: a person's own Code accounts (P2-T6). Own data only; no route returns a key or a login token, only states, public hints and numbers.
// Adults only: a child, a teen and a child-controlled guest get 403 on every route here.
import { allowOwnOutsideWorker, outsideWorkerAllowed } from "@/lib/codingOutsideAdmin";
import { healSavedKeySwitch } from "@/lib/codingOutsideHeal";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOwnerOrAdmin } from "@/lib/access";
import { cancelConnect, connectState, disconnect, startConnect, submitConnectCode } from "@/lib/codingOutsideLogin";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { LOGIN_AGENTS, PROVIDERS, clearApiKey, credentialStatus, detectLogin, limitsFor, mayHaveExternalCredential, setApiKey, usageSummary, mayConnectAgents } from "@/lib/codingAccounts";

export const codingAccountsRoutes = apiRouter();
const NO = "Coding with Claude or OpenAI accounts is for adults. Ask the person who manages Home.";
const refuse = (c: Context) => c.json({ error: NO }, 403);

const Agent = z.object({ id: z.enum(["claude_code", "codex", "claude_api", "openai_api"]), kind: z.enum(["login", "api_key"]), state: z.enum(["ready", "not_set_up", "not_installed", "not_checked"]), hint: z.string().optional(), turned_off: z.boolean().optional() });
const Status = z.object({ allowed: z.boolean(), agents: z.array(Agent) });
import { LocalUsageSummarySchema, localUsageSummary } from "@/lib/codingLocalUsage";
const Sum = z.object({ input_tokens: z.number(), output_tokens: z.number(), cached_tokens: z.number(), cost_usd: z.number().nullable() });
const Window = z.object({ used_percent: z.number(), resets_at: z.string().nullable() });
const Usage = z.object({
  totals: Sum, agents: z.array(Sum.extend({ agent: z.string() })), workers: z.array(Sum.extend({ worker: z.string(), agent: z.string() })),
  sessions: z.array(z.object({ session_id: z.string(), parent_session_id: z.string().nullable(), own: Sum, with_children: Sum })),
  /** R6: the local coder, by time, turns and tokens. No cost or quota field exists here. */
  local: LocalUsageSummarySchema,
});
const Limits = z.object({
  claude_code: z.object({ five_hour: Window.nullable(), seven_day: Window.nullable() }).nullable(),
  codex: z.object({ windows: z.array(z.object({ used_percent: z.number(), window_minutes: z.number().nullable(), resets_at: z.string().nullable() })) }).nullable(),
});
const ok = (schema: z.ZodTypeAny, description: string) => ({ 200: { content: { "application/json": { schema } }, description } });

/** A saved key or sign-in whose switch is off is not offered in chat, so the page must not call it connected. */
const SWITCH_OF = { claude_code: "claude-code", codex: "codex", claude_api: "claude-api" } as const;
const withSwitch = (personId: string, status: ReturnType<typeof credentialStatus>) => ({
  ...status,
  agents: status.agents.map((a) => (a.id !== "openai_api" && a.state === "ready" && !outsideWorkerAllowed(personId, SWITCH_OF[a.id]) ? { ...a, turned_off: true } : a)),
});

const statusR = createRoute({ method: "get", path: "/", tags: ["Code"], summary: "My Code accounts: which agents are ready (never a key or token)", middleware: [requireAuth] as const,
  responses: { ...ok(Status, "Account states."), ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(statusR, async (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  await Promise.all(LOGIN_AGENTS.map((a) => detectLogin(person, a)));
  healSavedKeySwitch(person);
  c.header("cache-control", "no-store");
  return c.json(withSwitch(person.id, credentialStatus(person)), 200);
});

const keyR = createRoute({ method: "put", path: "/{provider}/key", tags: ["Code"], summary: "Save my API key for a provider (stored encrypted, shown back only as a hint)", middleware: [requireAuth] as const,
  request: { params: z.object({ provider: z.enum(PROVIDERS) }), body: { content: { "application/json": { schema: z.object({ key: z.string().min(1).max(400) }).strict() } } } },
  responses: { ...ok(Status, "Saved; the new states."), ...errorResponses({ 400: "Not a key of that provider", 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(keyR, (c) => {
  const person = c.get("person"); const { provider } = c.req.valid("param");
  if (!mayConnectAgents(person)) return c.json({ error: "You do not have permission to use coding. Ask the person who manages Home to turn it on." }, 403) as never;
  const r = setApiKey(person, provider, c.req.valid("json").key);
  c.header("cache-control", "no-store");
  if (!r.ok) return c.json({ error: r.message }, r.reason === "not_allowed" ? 403 : 400) as never;
  // As a sign-in does: connecting your own account turns that agent on.
  if (provider === "anthropic") allowOwnOutsideWorker(person.id, "claude-api");
  return c.json(credentialStatus(person), 200);
});

const clearR = createRoute({ method: "delete", path: "/{provider}/key", tags: ["Code"], summary: "Remove my API key for a provider", middleware: [requireAuth] as const,
  request: { params: z.object({ provider: z.enum(PROVIDERS) }) },
  responses: { ...ok(Status, "Removed; the new states."), ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(clearR, (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  clearApiKey(person, c.req.valid("param").provider);
  return c.json(credentialStatus(person), 200);
});

const checkR = createRoute({ method: "post", path: "/{agent}/check", tags: ["Code"], summary: "Check whether the claude or codex program on this computer is signed in (a yes or no; Home never reads the login)", middleware: [requireAuth] as const,
  request: { params: z.object({ agent: z.enum(LOGIN_AGENTS) }) },
  responses: { ...ok(Agent, "The state."), ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(checkR, async (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  c.header("cache-control", "no-store");
  return c.json(await detectLogin(person, c.req.valid("param").agent, { fresh: true }), 200);
});

const Connect = z.object({
  state: z.enum(["idle", "starting", "waiting", "signed_in", "failed", "timed_out", "cancelled", "terminal_required"]),
  url: z.string().nullable(), code: z.string().nullable(), expires_at: z.string().nullable(), message: z.string().nullable(), command: z.string().nullable(),
});
const ConnectParams = z.object({ agent: z.enum(LOGIN_AGENTS) });
const connectR = createRoute({ method: "post", path: "/{agent}/connect", tags: ["Code"], summary: "Start the program's own sign-in inside my own config home; returns the link to finish it on my phone, with the one-time code to type there, or (Claude Code) waits for the code to paste back (Home keeps no credential). One attempt at a time; a second call returns the one running", middleware: [requireAuth] as const,
  request: { params: ConnectParams },
  responses: { ...ok(Connect, "The attempt: state waiting carries the link and code; failed and timed_out carry a plain message."), ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(connectR, async (c) => {
  const person = c.get("person");
  if (!mayConnectAgents(person)) return refuse(c) as never;
  c.header("cache-control", "no-store");
  return c.json(await startConnect(person.id, c.req.valid("param").agent), 200);
});
const codeR = createRoute({ method: "post", path: "/{agent}/connect/code", tags: ["Code"], summary: "Hand my sign-in the code the provider showed me (Claude Code). Written once to the program's input; never stored, logged or returned", middleware: [requireAuth] as const,
  request: { params: z.object({ agent: z.literal("claude_code") }), body: { content: { "application/json": { schema: z.object({ code: z.string().trim().min(1).max(600).regex(/^\S+$/, "Paste the whole code as one line, with no spaces.") }).strict() } } } },
  responses: { ...ok(Connect, "The attempt after the program answered, or still checking."), ...errorResponses({ 400: "Not valid", 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(codeR, async (c) => {
  const person = c.get("person");
  if (!mayConnectAgents(person)) return refuse(c) as never;
  c.header("cache-control", "no-store");
  return c.json(await submitConnectCode(person.id, c.req.valid("param").agent, c.req.valid("json").code), 200);
});
const connectStateR = createRoute({ method: "get", path: "/{agent}/connect", tags: ["Code"], summary: "Poll my sign-in attempt for this program (state, link and code while waiting, a plain message when it ended)", middleware: [requireAuth] as const,
  request: { params: ConnectParams },
  responses: { ...ok(Connect, "The attempt now."), ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(connectStateR, (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  c.header("cache-control", "no-store");
  return c.json(connectState(person.id, c.req.valid("param").agent), 200);
});
const connectCancelR = createRoute({ method: "post", path: "/{agent}/connect/cancel", tags: ["Code"], summary: "Stop my unfinished sign-in attempt for this program", middleware: [requireAuth] as const,
  request: { params: ConnectParams },
  responses: { ...ok(Connect, "The attempt after."), ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(connectCancelR, (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  c.header("cache-control", "no-store");
  return c.json(cancelConnect(person.id, c.req.valid("param").agent), 200);
});
const disconnectR = createRoute({ method: "delete", path: "/{agent}/connect", tags: ["Code"], summary: "Disconnect my account for this program: removes only my own config home for it", middleware: [requireAuth] as const,
  request: { params: z.object({ agent: z.enum(LOGIN_AGENTS) }) },
  responses: { ...ok(Agent, "The state after."), ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(disconnectR, async (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  const agent = c.req.valid("param").agent;
  disconnect(person.id, agent);
  return c.json(await detectLogin(person, agent, { fresh: true }), 200);
});

const Overview = z.object({ people: z.array(z.object({ person_id: z.string(), claude_code: z.boolean().nullable(), codex: z.boolean().nullable() })) });
const overviewR = createRoute({ method: "get", path: "/people", tags: ["Code"], summary: "Admin: which adults have connected Claude Code and Codex, yes or no per person (never usage, sessions or titles)", middleware: [requireAuth] as const,
  responses: { ...ok(Overview, "Connected or not."), ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only" }) } });
codingAccountsRoutes.openapi(overviewR, async (c) => {
  const me = c.get("person");
  if (!isOwnerOrAdmin(me)) return c.json({ error: "Only the person who manages Home can see this." }, 403) as never;
  const adults = db.select().from(people).all().filter((p) => mayHaveExternalCredential(p as PersonRow)) as PersonRow[];
  // The cache is empty after a restart, so each adult is read for real (the program's own yes or no in their own home), four at a time. A read that could not run (program missing, probe timed out) is null (not checked), never "not connected".
  const readOne = async (p: PersonRow, agent: "claude_code" | "codex"): Promise<boolean | null> => {
    try { const state = (await detectLogin(p, agent)).state; return state === "ready" ? true : state === "not_set_up" ? false : null; } catch { return null; }
  };
  const rows: { person_id: string; claude_code: boolean | null; codex: boolean | null }[] = new Array(adults.length);
  let next = 0;
  const worker = async (): Promise<void> => { for (let i = next++; i < adults.length; i = next++) { const p = adults[i]!; rows[i] = { person_id: p.id, claude_code: await readOne(p, "claude_code"), codex: await readOne(p, "codex") }; } };
  await Promise.all(Array.from({ length: Math.min(4, adults.length) }, worker));
  return c.json({ people: rows }, 200);
});

const usageR = createRoute({ method: "get", path: "/usage", tags: ["Code"], summary: "My Code usage: tokens and cost by agent, worker and session, helpers rolled up to their parent", middleware: [requireAuth] as const,
  request: { query: z.object({ from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional() }) },
  responses: { ...ok(Usage, "Usage."), ...errorResponses({ 400: "Not valid", 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(usageR, (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  const range = c.req.valid("query");
  return c.json({ ...usageSummary(person, range), local: localUsageSummary(person.id, range) }, 200);
});

const limitsR = createRoute({ method: "get", path: "/limits", tags: ["Code"], summary: "Limits the agents reported (an agent that did not report is null, so the screen hides its meter)", middleware: [requireAuth] as const,
  responses: { ...ok(Limits, "Limits."), ...errorResponses({ 401: "Not signed in", 403: "Adults only" }) } });
codingAccountsRoutes.openapi(limitsR, (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  return c.json(limitsFor(person), 200);
});
