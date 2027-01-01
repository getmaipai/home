// YT-GATE-01 (docs/design/youtube-in-home-2027-01-01.md decision 7; RULES.md C3 to C5, C10): the one place a web video id
// becomes something a person can see or play. Lists go through `filterWebVideos`; every route that turns an id into bytes or a
// URL is built by `webVideoRoutes` (or carries `webVideoGuard`), and tests/youtube/childGate.test.ts fails a route that does not.
// Fails closed: no viewer, a shared screen, or a minor asking about a video Home holds no record of, gets nothing.
//
// Nothing here is stored or written by the viewer. The approved list is the channel and link sources an adult named this person on
// (lib/media/access.ts); the limits are the existing `media.allowlist_only`, `content.*` and screen-time settings, none of which a
// child or teen can write.
import { and, inArray, isNull } from "drizzle-orm";
import { Hono, type Handler } from "hono";
import { createMiddleware } from "hono/factory";
import type { ContentRating } from "@maipai/spec/ratings/ts/contentRating";
import { db } from "@/db";
import { mediaSources } from "@/db/schema";
import { requireAuth } from "@/middleware/auth";
import { audienceBand, isAdultBand, isChildBand, isGuestRole, stricterBand, type AgeBand } from "@/lib/audience";
import { getDeviceById } from "@/lib/devices";
import { passForPerson } from "@/lib/filter/pass";
import { stampAllowed } from "@/lib/filter/stampCompare";
import { MEDIA_ALLOWLIST_KEY } from "@/settings/mediaKeys";
import type { AppEnv, PersonRow } from "@/types";
import { sourceVisibleTo } from "./access";
import { trips } from "./band";
import { sourceFromRow } from "./model";
import { mediaTimeUpRefusal } from "./watchTime";

export const WEB_VIDEO_GONE = "That video is not available.";

/** What the server knows about one video. Built by server code only, never from what a client sent. */
export interface WebVideo {
  videoId: string;
  channelId: string | null;
  title: string;
  channelTitle?: string | null;
  description?: string | null;
  /** The stored rating; null or absent is Unrated. */
  rating?: ContentRating | null;
}

/** Who is looking. `person` null is an unknown speaker; `surfaceBand` is the turn's or screen's own band, which can only tighten. */
export interface WebViewer {
  person: PersonRow | null;
  surfaceBand?: AgeBand;
  shared?: boolean;
}

/** The person whose protections apply, or null for the child result with nothing approved (chat rule 0: a shared screen, an
 * unknown speaker, or a surface stricter than the person signed in). */
function personFor(viewer: WebViewer): PersonRow | null {
  const { person, surfaceBand, shared } = viewer;
  if (!person || shared) return null;
  if (surfaceBand && stricterBand(audienceBand(person), surfaceBand) !== audienceBand(person)) return null;
  return person;
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);

/** The video or channel id an approved source's address names, or null. A handle address names neither, so it approves nothing. */
function approvedIdOf(kind: "channel" | "link", address: string): string | null {
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol !== "https:" || !HOSTS.has(url.hostname)) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  if (kind === "channel") return parts[0] === "channel" ? (parts[1] ?? null) : null;
  if (url.hostname === "youtu.be") return parts[0] ?? null;
  if (parts[0] === "watch") return url.searchParams.get("v");
  return parts[0] === "shorts" || parts[0] === "live" ? (parts[1] ?? null) : null;
}

/** The channel and video ids approved for this person: a live source an adult named them on, or one made for them. A source shared
 * with the whole household is not an approval. */
function approvedFor(person: PersonRow): { channels: Set<string>; videos: Set<string> } {
  const channels = new Set<string>();
  const videos = new Set<string>();
  const rows = db.select().from(mediaSources).where(and(inArray(mediaSources.kind, ["channel", "link"]), isNull(mediaSources.deletedAt))).all();
  for (const row of rows) {
    let source: ReturnType<typeof sourceFromRow>;
    try { source = sourceFromRow(row); } catch { continue; }
    const named = Array.isArray(source.visible_to) && source.visible_to.includes(person.id);
    const own = source.scope === "person" && source.owner_person_id === person.id;
    if (!(named || own) || !sourceVisibleTo(source, person) || !source.url) continue;
    const kind = source.kind === "channel" ? "channel" : "link";
    const id = approvedIdOf(kind, source.url);
    if (id) (kind === "channel" ? channels : videos).add(id);
  }
  return { channels, videos };
}

/** The one decision, built once per request or list. */
function judgeFor(viewer: WebViewer): (video: WebVideo) => boolean {
  const person = personFor(viewer);
  if (!person) return () => false;
  const pass = passForPerson(person);
  const ceiling = pass.ceiling.web;
  const unratedAllowed = pass.unrated.has("web");
  const minor = !isAdultBand(pass.band);
  // A guest's settings resolve as an adult's, so a guest given child controls is held to the approved list here.
  const approvedOnly = pass.settings[MEDIA_ALLOWLIST_KEY] === true || (isGuestRole(person.role) && isChildBand(pass.band));
  const approved = approvedOnly ? approvedFor(person) : null;
  return (video) => {
    // The stored rating applies to everyone: Prohibited is over every ceiling. At X this is the only question (C2).
    if (!stampAllowed(video.rating ?? null, ceiling, unratedAllowed)) return false;
    if (approved && !approved.videos.has(video.videoId) && !(video.channelId && approved.channels.has(video.channelId))) return false;
    return !minor || !trips([video.title, video.channelTitle, video.description].filter(Boolean).join(". "));
  };
}

/** The C5 list filter: every list of web videos leaves the server through this. A dropped row is not mentioned (C10). */
export function filterWebVideos<T extends WebVideo>(viewer: WebViewer, rows: readonly T[]): T[] {
  return rows.filter(judgeFor(viewer));
}

/** The safe mode a search is asked with: strict for anyone below X, off at X. The results are still filtered. */
export function webVideoSearchMode(viewer: WebViewer): "strict" | "off" {
  const person = personFor(viewer);
  return person && passForPerson(person).ceiling.web === 4 ? "off" : "strict";
}

/** The server's own record of one id, or null when it has none. */
export type WebVideoLookup = (videoId: string, person: PersonRow) => WebVideo | null | Promise<WebVideo | null>;

export type WebVideoEnv = { Variables: AppEnv["Variables"] & { webVideo: WebVideo } };

const GUARD = Symbol.for("maipai.webVideoGuard");
export const isWebVideoGuard = (handler: unknown): boolean => typeof handler === "function" && GUARD in handler;

/** A screen the whole room sees: its viewer is whoever is in front of it, not the person its session names. */
function onSharedScreen(deviceId: string | undefined): boolean {
  const kind = deviceId ? getDeviceById(deviceId)?.kind : undefined;
  return kind === "tv" || kind === "pod";
}

/** The route guard: runs after `requireAuth`, reads `:videoId`, and sets `webVideo` only when this viewer may have it. An adult
 * whose server record is missing still passes (unfiltered); anyone else does not. */
export function webVideoGuard(lookup: WebVideoLookup) {
  const guard = createMiddleware<WebVideoEnv>(async (c, next) => {
    const videoId = c.req.param("videoId") ?? "";
    if (!VIDEO_ID.test(videoId)) return c.json({ error: WEB_VIDEO_GONE }, 404);
    const person = c.get("person");
    const shared = onSharedScreen(c.get("deviceId"));
    const found = await lookup(videoId, person);
    const known = found && found.videoId === videoId ? found : null;
    const viewer = personFor({ person, shared });
    if (!viewer || (!known && !isAdultBand(audienceBand(viewer)))) return c.json({ error: WEB_VIDEO_GONE }, 404);
    const video: WebVideo = known ?? { videoId, channelId: null, title: "" };
    // With no record there is nothing to rate: an adult's unrated id passes, as an unrated title does on their lists.
    const allowed = known ? judgeFor({ person })(video) : webVideoSearchMode({ person }) === "off";
    if (!allowed) return c.json({ error: WEB_VIDEO_GONE }, 404);
    const timeUp = mediaTimeUpRefusal(person);
    if (timeUp) return c.json(timeUp, 403);
    c.set("webVideo", video);
    await next();
  });
  return Object.assign(guard, { [GUARD]: true });
}

/** The operations that turn an id into bytes or a URL. A route file gives the handlers; the paths and the guard are fixed here. */
export const WEB_VIDEO_OPERATIONS = {
  stream: { method: "GET", path: "/video/:videoId/stream" },
  hls: { method: "GET", path: "/video/:videoId/hls/*" },
  file: { method: "GET", path: "/video/:videoId/file" },
  save: { method: "POST", path: "/video/:videoId/save" },
  export: { method: "POST", path: "/video/:videoId/export" },
} as const;

export type WebVideoOperation = keyof typeof WEB_VIDEO_OPERATIONS;

export function webVideoRoutes(lookup: WebVideoLookup, handlers: Record<WebVideoOperation, Handler<WebVideoEnv>>): Hono<WebVideoEnv> {
  const router = new Hono<WebVideoEnv>();
  const guard = webVideoGuard(lookup);
  for (const name of Object.keys(WEB_VIDEO_OPERATIONS) as WebVideoOperation[]) {
    const { method, path } = WEB_VIDEO_OPERATIONS[name];
    router.on(method, path, requireAuth, guard, handlers[name]);
  }
  return router;
}
