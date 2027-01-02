import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { mayHaveExternalCredential } from "@/lib/codingAccounts";
import { mediaAppAllowed } from "@/lib/media/appHost";
import { NoLinkInProgress, pollYouTubeLink, startYouTubeLink, forgetYouTubeAccount, youtubeAccountStatus } from "@/lib/youtubeAccount";
import { enqueueYouTubePush, PUSH_ACTIONS, syncYouTubeAccount, youtubeSyncStatus } from "@/lib/youtubeSync";

export const youtubeAccountRoutes = apiRouter();
const State = z.object({ linked: z.boolean(), status: z.enum(["active", "expired", "not_linked"]) });
const Start = z.object({ user_code: z.string(), verification_url: z.string(), interval: z.number() });
const Poll = z.object({ status: z.enum(["pending", "slow_down", "expired", "denied", "linked"]) });
const ok = (schema: z.ZodTypeAny, description: string) => ({ 200: { content: { "application/json": { schema } }, description } });
const refuseMessage = "Only an adult profile can link a YouTube account. Switch to your own adult profile or ask the person who manages Home to help.";
const refuse = (c: Context) => c.json({ error: refuseMessage }, 403);
const noApp = (c: Context) => c.json({ error: "The Videos app is off for your profile. Ask the person who manages Home to turn it on." }, 403);

const statusRoute = createRoute({ method: "get", path: "/", tags: ["YouTube"], summary: "My YouTube account link status (never returns a token)", middleware: [requireAuth] as const, responses: { ...ok(State, "Only linked state; no credential is returned."), ...errorResponses({ 401: "Not signed in", 403: "Adult profile required" }) } });
youtubeAccountRoutes.openapi(statusRoute, (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  c.header("cache-control", "no-store");
  return c.json(youtubeAccountStatus(person.id), 200);
});

const linkRoute = createRoute({ method: "post", path: "/link", tags: ["YouTube"], summary: "Start linking my YouTube account using a TV device code", middleware: [requireAuth] as const, responses: { ...ok(Start, "Public code and verification link; the device code stays on the server."), ...errorResponses({ 401: "Not signed in", 403: "Adult profile required", 503: "Stack unavailable" }) } });
youtubeAccountRoutes.openapi(linkRoute, async (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  c.header("cache-control", "no-store");
  try { return c.json(await startYouTubeLink(person.id), 200); }
  catch (error) { return c.json({ error: error instanceof Error ? error.message : "The Stack could not start linking. Check that it is running, then try again." }, 503) as never; }
});

const pollRoute = createRoute({ method: "post", path: "/link/poll", tags: ["YouTube"], summary: "Check the TV device-code link in progress", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: z.object({}).strict() } } } }, responses: { ...ok(Poll, "The link state; no credential is returned."), ...errorResponses({ 400: "No link in progress", 401: "Not signed in", 403: "Adult profile required", 503: "Stack unavailable" }) } });
youtubeAccountRoutes.openapi(pollRoute, async (c) => {
  const person = c.get("person");
  if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  c.header("cache-control", "no-store");
  try { return c.json(await pollYouTubeLink(person.id), 200); }
  catch (error) { return c.json({ error: error instanceof Error ? error.message : "The Stack could not check linking. Try again." }, error instanceof NoLinkInProgress ? 400 : 503) as never; }
});

const unlinkRoute = createRoute({ method: "delete", path: "/", tags: ["YouTube"], summary: "Unlink my YouTube account and ask the Stack to revoke it", middleware: [requireAuth] as const, responses: { ...ok(z.object({ linked: z.literal(false), status: z.literal("not_linked"), note: z.string().optional() }), "The local credential has been wiped; a note says when the revoke did not go through."), ...errorResponses({ 401: "Not signed in" }) } });
youtubeAccountRoutes.openapi(unlinkRoute, async (c) => {
  const person = c.get("person");
  // No age gate here: anyone may remove their own stored link, including someone who is no longer allowed to make one.
  const revoked = await forgetYouTubeAccount(person.id);
  c.header("cache-control", "no-store");
  return c.json({ linked: false as const, status: "not_linked" as const, ...(revoked ? {} : { note: "Home removed the link, but could not revoke it with Google. Remove MaiPai's access from your Google account's security page." }) }, 200);
});

const syncRoute = createRoute({ method: "post", path: "/sync", tags: ["YouTube"], summary: "Synchronize my linked video account", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: z.object({}).strict() } } } }, responses: { ...ok(z.record(z.string(), z.unknown()), "Per-list completeness and sync result."), ...errorResponses({ 401: "Not signed in", 403: "Adult profile required", 503: "Account service unavailable" }) } });
youtubeAccountRoutes.openapi(syncRoute, async (c) => {
  const person = c.get("person"); if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  if (!mediaAppAllowed(person, "video")) return noApp(c) as never;
  c.header("cache-control", "no-store");
  return c.json(await syncYouTubeAccount(person), 200);
});

const statusSyncRoute = createRoute({ method: "get", path: "/sync", tags: ["YouTube"], summary: "Read my account sync result and pending pushes", middleware: [requireAuth] as const, responses: { ...ok(z.record(z.string(), z.unknown()), "Completeness, push state and filtered video records."), ...errorResponses({ 401: "Not signed in", 403: "Adult profile required" }) } });
youtubeAccountRoutes.openapi(statusSyncRoute, (c) => {
  const person = c.get("person"); if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  if (!mediaAppAllowed(person, "video")) return noApp(c) as never;
  c.header("cache-control", "no-store"); return c.json(youtubeSyncStatus(person), 200);
});

const pushRoute = createRoute({ method: "post", path: "/push", tags: ["YouTube"], summary: "Queue an account change", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: z.object({ action: z.enum(PUSH_ACTIONS), id: z.string().min(1).max(200) }).strict() } } } }, responses: { ...ok(z.object({ queued: z.literal(true) }), "The action is stored in the push outbox."), ...errorResponses({ 400: "Invalid action", 401: "Not signed in", 403: "Adult profile required" }) } });
youtubeAccountRoutes.openapi(pushRoute, async (c) => {
  const person = c.get("person"); if (!mayHaveExternalCredential(person)) return refuse(c) as never;
  if (!mediaAppAllowed(person, "video")) return noApp(c) as never;
  await enqueueYouTubePush(person, c.req.valid("json").action, c.req.valid("json").id);
  c.header("cache-control", "no-store"); return c.json({ queued: true as const }, 200);
});
