import { mediaAppGate } from "@/middleware/mediaAppGate";
import { and, eq, isNull } from "drizzle-orm";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { readableItem } from "@/lib/media/access";
import { itemFromRow } from "@/lib/media/model";
import { getStamp } from "@/lib/filter/stamps";
import { getProgress } from "@/lib/media/progress";
import { runYouTubeExport } from "@/lib/media/youtubeExport";
import { videoChapters, askAboutVideo, rewrittenVideoTitles, transcriptFor } from "@/lib/media/youtubeExtras";
import { mediaInsight, INSIGHT_KINDS, factCheck, tellMore, translateCues } from "@/lib/media/insights/index";
import { descriptionLinks } from "@/lib/media/descriptionLinks";
import { requireAuth, requireRole } from "@/middleware/auth";
import { audienceBand, isAdultBand } from "@/lib/audience";
import { webVideoGuard, type WebVideo, type WebVideoEnv } from "@/lib/media/webWatch";

export const youtubeExtrasRoutes = apiRouter();

const exportRoute = createRoute({ method: "post", path: "/export", tags: ["YouTube"], summary: "Export followed YouTube videos", middleware: [requireRole("owner", "admin"), mediaAppGate("video")], responses: { 200: { content: { "application/json": { schema: z.object({ exported: z.number(), files: z.number() }) } }, description: "Exported saved videos." }, ...errorResponses({ 401: "Not signed in", 403: "Admin only" }) } });
youtubeExtrasRoutes.openapi(exportRoute, async (c) => c.json(await runYouTubeExport(c.get("person")), 200));

function readableSavedItem(videoId: string, person: WebVideoEnv["Variables"]["person"]) {
  const rows = db.select().from(mediaItems).where(and(eq(mediaItems.externalId, videoId), isNull(mediaItems.deletedAt))).all();
  for (const row of rows) {
    let item;
    try { item = itemFromRow(row); } catch { continue; }
    const external = item.external as ({ extractor?: string; id?: string } | null);
    if (item.kind !== "video" || external?.extractor !== "youtube" || external.id !== videoId) continue;
    if (!readableItem(person, item.id)) continue;
    return item;
  }
  return null;
}

async function savedVideo(videoId: string, person: WebVideoEnv["Variables"]["person"]): Promise<WebVideo | null> {
  const item = readableSavedItem(videoId, person);
  if (!item) return null;
  const external = item.external as ({ channel_id?: string; channel_name?: string } | null);
  return { videoId, channelId: external?.channel_id ?? null, title: item.title, channelTitle: external?.channel_name ?? null, description: item.description ?? undefined, rating: getStamp("media_item", item.id) };
}

const params = idParamSchema("videoId", "aaaaaaaaaaa");
const common = { middleware: [requireAuth, webVideoGuard(savedVideo) as never] };
const chapterRoute = createRoute({ method: "get", path: "/{videoId}/chapters", tags: ["YouTube"], summary: "Get saved video chapters", ...common, request: { params }, responses: { 200: { content: { "application/json": { schema: z.object({ chapters: z.array(z.object({ seconds: z.number(), title: z.string() })), ai_made: z.boolean() }) } }, description: "Chapters for a gated video." }, ...errorResponses({ 401: "Not signed in", 403: "Screen time limit reached", 404: "Video unavailable" }) } });
youtubeExtrasRoutes.openapi(chapterRoute, async (c) => {
  const video = (c as unknown as Context<WebVideoEnv>).var.webVideo;
  const item = readableSavedItem(video.videoId, c.get("person"));
  const result = await videoChapters({ person: c.get("person"), video, description: item?.description ?? undefined, duration: item?.duration_s ?? 0 });
  return c.json(result, 200);
});

const askBody = z.object({ question: z.string().trim().min(1).max(2000).optional(), insight: z.enum(INSIGHT_KINDS).optional(), fact_check: z.literal(true).optional(), tell_more: z.string().trim().min(1).max(200).optional(), translate: z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/).max(35).optional() }).strict()
  .refine((body) => [body.question, body.insight, body.fact_check, body.tell_more, body.translate].filter(Boolean).length === 1, "Send exactly one of question, insight, fact_check, tell_more or translate.");
const askRoute = createRoute({ method: "post", path: "/{videoId}/ask", tags: ["YouTube"], summary: "Ask about a saved video", ...common, request: { params, body: { content: { "application/json": { schema: askBody } } } }, responses: { 200: { content: { "application/json": { schema: z.object({ summary: z.string().nullable(), answer: z.string().nullable(), moments: z.array(z.object({ seconds: z.number(), text: z.string() })), recap: z.string().nullable(), insight: z.unknown().nullable() }) } }, description: "Answer based on the video transcript." }, ...errorResponses({ 401: "Not signed in", 403: "Screen time limit reached, or adults only", 404: "Video unavailable", 422: "Invalid question" }) } });
youtubeExtrasRoutes.openapi(askRoute, async (c) => {
  const person = c.get("person");
  const video = (c as unknown as Context<WebVideoEnv>).var.webVideo;
  const body = c.req.valid("json");
  // Web-backed reads are for adults only: refused before any transcript, model or search call.
  if ((body.fact_check || body.tell_more) && !isAdultBand(audienceBand(person))) return c.json({ error: "Only an adult can use this." }, 403);
  if (body.insight || body.fact_check) {
    const fetched = await transcriptFor(person, video);
    const insight = fetched ? (body.fact_check
      ? await factCheck({ person, source: { title: video.title, duration: fetched.duration, cues: fetched.cues } })
      : await mediaInsight({ person, source: { title: video.title, description: video.description ?? undefined, duration: fetched.duration, cues: fetched.cues }, kind: body.insight! })) : null;
    return c.json({ summary: null, answer: null, moments: [], recap: null, insight }, 200);
  }
  if (body.translate) {
    const fetched = await transcriptFor(person, video);
    const cues = fetched ? await translateCues(person, fetched.cues, body.translate) : null;
    return c.json({ summary: null, answer: null, moments: [], recap: null, insight: cues ? { cues } : null }, 200);
  }
  if (body.tell_more) {
    const insight = await tellMore({ person, subject: body.tell_more });
    return c.json({ summary: null, answer: null, moments: [], recap: null, insight }, 200);
  }
  const item = readableSavedItem(video.videoId, person);
  const progress = item ? getProgress(person.id, item.id) : null;
  const position = progress && "seconds" in progress.position ? progress.position.seconds : 0;
  return c.json({ ...(await askAboutVideo({ person, video, question: body.question, position_s: position })), insight: null }, 200);
});

const titleRoute = createRoute({ method: "get", path: "/{videoId}/titles", tags: ["YouTube"], summary: "Get a cleaned saved video title", ...common, request: { params }, responses: { 200: { content: { "application/json": { schema: z.object({ title: z.string(), original: z.string(), description: z.string(), rewritten: z.boolean(), links: z.array(z.object({ label: z.string(), url: z.string() })) }) } }, description: "Cleaned title and description." }, ...errorResponses({ 401: "Not signed in", 403: "Screen time limit reached", 404: "Video unavailable" }) } });
youtubeExtrasRoutes.openapi(titleRoute, async (c) => {
  const person = c.get("person");
  const video = (c as unknown as Context<WebVideoEnv>).var.webVideo;
  return c.json({ ...(await rewrittenVideoTitles({ person, video, description: video.description ?? undefined })), links: descriptionLinks(person, video.description ?? "") }, 200);
});
