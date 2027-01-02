// YT-LIVE-01: Home decides who may start, see, stop and download a live recording; the Stack has no people.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { webVideoGuard } from "@/lib/media/webWatch";
import { webVideoLookup } from "@/lib/media/youtubeLookup";
import { getHouseholdSettingValue } from "@/lib/settings";
import { audienceBand, isAdultBand } from "@/lib/audience";
import { hashApiKeySecret } from "@/lib/secret";
import { createStackHttp } from "@/lib/stack/http";
import type { Context } from "hono";
import type { AppEnv } from "@/types";

const stack = createStackHttp({ makeError: (_s, _c, message) => new Error(message), noStackMessage: "Recording is unavailable. Start the engine, then try again.", unreachableMessage: "The engine is not answering. Check that it is running, then try again.", timeoutMs: 60_000 });
export const __setYouTubeRecordingFetchForTests = stack.__setFetchForTests;
export function __resetYouTubeRecordingsForTests() { stack.__setFetchForTests(null); started.clear(); }
const ceiling = () => { const n = Number(getHouseholdSettingValue("youtube.max_height") ?? 1080); return [360,480,720,1080,1440,2160].includes(n) ? n : 1080; };
// The Stack keeps one opaque string per recording. It carries the video id and a hash of the person, so ownership and the
// child gate survive a Home restart without a second store.
const callerFor = (videoId: string, personId: string) => `${videoId}.${hashApiKeySecret(`youtube-recording|${personId}`).slice(0, 32)}`;
/** The recording this person started on a video, so its page can offer Stop. A restart forgets it; the Stack's own limit still ends it. */
const started = new Map<string, string>();
export const youtubeRecordingOf = (videoId: string, personId: string) => started.get(callerFor(videoId, personId)) ?? null;
// The video gate, which also asks the Video app access check.
const common = [requireAuth, webVideoGuard((id) => webVideoLookup(id)) as never];
const params = z.object({ videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/) });
const bad = (c: Context<AppEnv>, status: number, error: string) => c.json({ error }, status as 403) as never;
export const youtubeLiveRoutes = apiRouter();
youtubeLiveRoutes.openapi(createRoute({ method: "post", path: "/{videoId}/recording", tags: ["YouTube"], summary: "Start a live video recording", middleware: common as never, request: { params, body: { content: { "application/json": { schema: z.object({ max_height: z.number().int().min(360).max(2160) }).strict() } } } }, responses: { 202: { content: { "application/json": { schema: z.object({ recording: z.string() }) } }, description: "Recording started." }, ...errorResponses({ 400: "Invalid request", 403: "Video unavailable", 429: "Recorder busy", 503: "Engine unavailable" }) } }), async (c) => {
  const ctx = c as unknown as Context<AppEnv>;
  const person = ctx.get("person"); if (getHouseholdSettingValue("youtube.enabled") !== true) return bad(ctx, 403, "YouTube is turned off. Ask an owner to turn it on in Settings.");
  const body = z.object({ max_height: z.number().int().min(360).max(2160) }).safeParse(await ctx.req.json().catch(() => null));
  if (!body.success) return bad(ctx, 400, "Choose a recording quality from 360p to 2160p, then try again.");
  const height = Math.min(body.data.max_height, ceiling());
  try { const response = await stack.request("/stack/v1/youtube/recordings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ video: ctx.req.param("videoId"), audience: isAdultBand(audienceBand(person)) ? "adult" : "child", max_height: height, caller: callerFor(ctx.req.param("videoId")!, person.id) }) });
    if (response.status === 429) return bad(ctx, 429, "A recording is already running. Stop it or wait for it to finish, then try again.");
    if (!response.ok) return bad(ctx, 503, "Home could not start the recording. Check the engine, then try again.");
    const data = await response.json() as { recording?: string }; if (!data.recording) return bad(ctx, 503, "The engine did not return a recording id. Try again.");
    started.set(callerFor(ctx.req.param("videoId")!, person.id), data.recording);
    return ctx.json({ recording: data.recording }, 202);
  } catch { return bad(ctx, 503, "The engine is not answering. Check that it is running, then try again."); }
});
const idParams = params.extend({ id: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/) });
const recordingResponses = { 200: { description: "Recording", content: { "application/json": { schema: z.record(z.string(), z.unknown()) } } }, ...errorResponses({ 401: "Not signed in", 403: "Not your recording", 404: "Recording unavailable", 503: "Engine unavailable" }) };
const GONE = "That recording is not available. Start a new one from the video page.";

/** The recording, only for the person who started it or an owner or admin. */
async function allowed(c: Context<AppEnv>, id: string): Promise<{ row: Record<string, unknown> } | { refused: never }> {
  const response = await stack.request(`/stack/v1/youtube/recordings/${id}`).catch(() => null);
  if (!response) return { refused: bad(c, 503, "The engine is not answering. Check that it is running, then try again.") };
  if (!response.ok) return { refused: bad(c, 404, GONE) };
  const { caller, ...row } = await response.json() as Record<string, unknown>;
  const videoId = String(caller ?? "").split(".")[0]!;
  if (videoId !== c.req.param("videoId")) return { refused: bad(c, 404, GONE) };
  const person = c.get("person");
  const mine = caller === callerFor(videoId, person.id);
  if (!mine && person.role !== "owner" && person.role !== "admin") return { refused: bad(c, 403, "This recording belongs to someone else. Ask the person who started it, or an admin.") };
  return { row };
}

youtubeLiveRoutes.openapi(createRoute({ method: "get", path: "/{videoId}/recording/{id}", tags: ["YouTube"], summary: "Read recording status", middleware: common as never, request: { params: idParams }, responses: recordingResponses }), async (c) => {
  const found = await allowed(c as unknown as Context<AppEnv>, c.req.valid("param").id);
  return "refused" in found ? found.refused : c.json(found.row, 200);
});
youtubeLiveRoutes.openapi(createRoute({ method: "post", path: "/{videoId}/recording/{id}/stop", tags: ["YouTube"], summary: "Stop a recording", middleware: common as never, request: { params: idParams }, responses: recordingResponses }), async (c) => {
  const ctx = c as unknown as Context<AppEnv>;
  const id = c.req.valid("param").id;
  const found = await allowed(ctx, id);
  if ("refused" in found) return found.refused;
  const response = await stack.request(`/stack/v1/youtube/recordings/${id}/stop`, { method: "POST" }).catch(() => null);
  if (response?.ok) started.delete(callerFor(c.req.valid("param").videoId, ctx.get("person").id));
  return response?.ok ? c.json(await response.json() as Record<string, unknown>, 200) : bad(ctx, 503, "Home could not stop that recording. Check the engine, then try again.");
});
youtubeLiveRoutes.openapi(createRoute({ method: "get", path: "/{videoId}/recording/{id}/file", tags: ["YouTube"], summary: "Download a recording", middleware: common as never, request: { params: idParams }, responses: { 200: { description: "MP4 recording" }, 206: { description: "MP4 byte range" }, ...errorResponses({ 401: "Not signed in", 403: "Not your recording", 404: "Recording unavailable", 503: "Engine unavailable" }) } }), async (c) => {
  const ctx = c as unknown as Context<AppEnv>;
  const id = c.req.valid("param").id;
  const found = await allowed(ctx, id);
  if ("refused" in found) return found.refused;
  if (getHouseholdSettingValue("youtube.enabled") !== true) return bad(ctx, 404, GONE);
  const range = c.req.header("Range");
  const response = await stack.request(`/stack/v1/youtube/recordings/${id}/file`, { headers: range ? { Range: range } : {} }).catch(() => null);
  if (!response || (!response.ok && response.status !== 416)) return bad(ctx, 404, "That recording is not ready. Wait for it to finish, then try again.");
  const headers = new Headers({ "content-type": "video/mp4" });
  for (const name of ["content-range", "content-length", "accept-ranges"]) { const value = response.headers.get(name); if (value) headers.set(name, value); }
  return new Response(response.body, { status: response.status, headers });
});
