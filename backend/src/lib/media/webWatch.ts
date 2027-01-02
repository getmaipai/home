// YT-GATE-01 (docs/design/youtube-in-home-2027-01-01.md decision 7; RULES.md C3 to C5, C10): the one place a web video id
// becomes something a person can see or play. Lists go through `filterWebVideos`; every route that turns an id into bytes or a
// URL is built by `webVideoRoutes` (or carries `webVideoGuard`), and tests/youtube/childGate.test.ts fails a route that does not.
// Fails closed: no viewer, a shared screen, or a minor asking about a video Home holds no record of, gets nothing.
//
// Nothing here is stored or written by the viewer. The approved list is the channel and link sources an adult named this person on
// (lib/media/access.ts). The limits are `youtube.restriction` and `youtube.allow_unrated` per person, `youtube.guest_restriction`
// for every guest, and the `content.*` and screen-time settings, none of which a child or teen can write.
import { and, eq, inArray, isNull, like } from "drizzle-orm";
import { Hono, type Handler } from "hono";
import { createMiddleware } from "hono/factory";
import type { ContentRating } from "@maipai/spec/ratings/ts/contentRating";
import { db } from "@/db";
import { mediaItems, mediaSources, settingsValues } from "@/db/schema";
import { requireAuth } from "@/middleware/auth";
import { audienceBand, isAdultBand, isGuestRole, stricterBand, type AgeBand } from "@/lib/audience";
import { getDeviceById } from "@/lib/devices";
import { passForPerson, type Pass } from "@/lib/filter/pass";
import { stampAllowed } from "@/lib/filter/stampCompare";
import { resolveLayeredScalar } from "@/lib/layeredScalar";
import { getHouseholdSettingValue } from "@/lib/settings";
import { getStackClient } from "@/lib/stackEngine";
import { getRegistryKey } from "@/lib/settingsRegistry";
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
  durationS?: number | null;
  short?: boolean;
  altered?: boolean;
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
const ALTERED_KEY = "youtube.altered_verdicts";
function alteredVerdicts(): Record<string, boolean> {
  const row = db.select().from(settingsValues).where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, ALTERED_KEY))).get();
  try { const parsed = JSON.parse(row?.value ?? "{}"); return parsed && typeof parsed === "object" ? parsed as Record<string, boolean> : {}; } catch { return {}; }
}
export function knownAltered(videoId: string): boolean | undefined { const value = alteredVerdicts()[videoId]; return typeof value === "boolean" ? value : undefined; }
export function rememberAltered(videoId: string, value: boolean) {
  if (!VIDEO_ID.test(videoId)) return;
  const rows = alteredVerdicts(); delete rows[videoId]; rows[videoId] = value;
  const entries = Object.entries(rows).slice(-2000);
  const updatedAt = new Date().toISOString();
  db.insert(settingsValues).values({ scope: "household", key: ALTERED_KEY, value: JSON.stringify(Object.fromEntries(entries)), hlc: "0", source: "home", updatedAt }).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: JSON.stringify(Object.fromEntries(entries)), updatedAt } }).run();
}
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

const markedExplicit = new Set<string>();
/** Call when YouTube Music marks a song explicit; the mark outlives the record a route later looks the id up by. */
export function markExplicitSong(videoId: string): void { markedExplicit.add(videoId); }
export function forgetExplicitSongsForTests(): void { markedExplicit.clear(); }
/** Marked since start, or stored on a saved copy (removed ones too) or a saved station. */
export function isExplicitSong(videoId: string): boolean {
  if (markedExplicit.has(videoId)) return true;
  if (db.select({ id: mediaItems.id }).from(mediaItems).where(and(eq(mediaItems.externalId, videoId), eq(mediaItems.advisoryExplicit, true))).limit(1).get()) return true;
  return db.select({ station: mediaSources.station }).from(mediaSources).where(and(eq(mediaSources.kind, "station"), like(mediaSources.station, `%${videoId}%`))).all().some((row) => {
    try {
      const held = JSON.parse(row.station ?? "{}") as { seed?: string; explicit?: boolean };
      return held.explicit === true && held.seed === videoId;
    } catch { return false; } // a row that no longer parses names no song
  });
}

type Restriction = "approved" | "strict" | "unfiltered";
const asRestriction = (value: unknown): Restriction => (value === "strict" || value === "unfiltered" ? value : "approved");

/** A person's own YouTube setting, at the band they are held to (a guest's is the band their controls give). */
export function layeredWebSetting(key: string, person: PersonRow, pass: Pass = passForPerson(person)): unknown {
  const def = getRegistryKey(key);
  return def ? resolveLayeredScalar(def, person.id, pass.band).value : undefined;
}

/** Every guest takes the household's one guest setting, approved unless an admin loosens it, whatever controls the guest has.
 * A value that cannot be read is approved. */
function restrictionOf(person: PersonRow, pass: Pass): Restriction {
  return asRestriction(isGuestRole(person.role) ? getHouseholdSettingValue("youtube.guest_restriction") : layeredWebSetting("youtube.restriction", person, pass));
}

/** The one decision, built once per request or list. */
function judgeFor(viewer: WebViewer): (video: WebVideo) => boolean {
  const person = personFor(viewer);
  if (!person) return () => false;
  const pass = passForPerson(person);
  const ceiling = pass.ceiling.web;
  const unratedAllowed = pass.unrated.has("web") || (!isGuestRole(person.role) && layeredWebSetting("youtube.allow_unrated", person, pass) === true);
  const minor = !isAdultBand(pass.band);
  const hideAltered = minor && getHouseholdSettingValue("youtube.hide_altered_for_minors") !== false;
  const approvedOnly = restrictionOf(person, pass) === "approved";
  const approved = approvedOnly ? approvedFor(person) : null;
  const hiddenChannels = textList(layeredWebSetting("youtube.hidden_channels", person, pass));
  const hiddenKeywords = [...textList(layeredWebSetting("youtube.hidden_keywords", person, pass))];
  const shorts = layeredWebSetting("youtube.no_shorts", person, pass) !== true;
  return (video) => {
    // The stored rating applies to everyone: Prohibited is over every ceiling. At X this is the only question (C2).
    if (!stampAllowed(video.rating ?? null, ceiling, unratedAllowed)) return false;
    if (hideAltered && (video.altered === true || knownAltered(video.videoId) === true)) return false;
    // A child or teen never gets an explicit song: not through an approval, an unrated allowance or an older stamp.
    if (minor && isExplicitSong(video.videoId)) return false;
    if (approved && !approved.videos.has(video.videoId) && !(video.channelId && approved.channels.has(video.channelId))) return false;
    if ((video.channelId && hiddenChannels.has(normalize(video.channelId))) || (video.channelTitle && hiddenChannels.has(normalize(video.channelTitle)))) return false;
    if (hiddenKeywords.some((word) => phraseIn([video.title, video.channelTitle, video.description].filter(Boolean).join(" "), word))) return false;
    if (!shorts && (video.short === true || (typeof video.durationS === "number" && video.durationS <= 60))) return false;
    return !minor || !trips([video.title, video.channelTitle, video.description].filter(Boolean).join(". "));
  };
}

const normalize = (value: string) => value.trim().toLocaleLowerCase();
function textList(value: unknown): Set<string> {
  if (typeof value !== "string") return new Set();
  return new Set(value.split(/[\n,;]+/).map(normalize).filter(Boolean));
}
function phraseIn(text: string, phrase: string): boolean {
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[^\\p{L}\\p{N}_])`, "iu").test(text);
}

export function watchFlags(viewer: WebViewer): { autoplay: boolean; shorts: boolean; suggestions: boolean } {
  const person = personFor(viewer);
  if (!person) return { autoplay: false, shorts: false, suggestions: false };
  const pass = passForPerson(person);
  const off = (key: string) => layeredWebSetting(`youtube.${key}`, person, pass) === true;
  return { autoplay: !off("no_autoplay"), shorts: !off("no_shorts"), suggestions: !off("no_suggestions") };
}

/** The same decision for a caller that walks its own rows. */
export const webVideoJudge = (viewer: WebViewer): ((video: WebVideo) => boolean) => judgeFor(viewer);

/** The C5 list filter: every list of web videos leaves the server through this. A dropped row is not mentioned (C10). */
export function filterWebVideos<T extends WebVideo>(viewer: WebViewer, rows: readonly T[]): T[] {
  return rows.filter(judgeFor(viewer));
}

/** A channel or playlist row has no rating of its own: an approved-only person sees it only when its channel is approved, and a
 * minor never sees a title the content words trip. */
export function webCollectionAllowed(viewer: WebViewer, row: { channelId: string | null; title: string }): boolean {
  const person = personFor(viewer);
  if (!person) return false;
  const pass = passForPerson(person);
  if (restrictionOf(person, pass) === "approved" && !(row.channelId && approvedFor(person).channels.has(row.channelId))) return false;
  return isAdultBand(pass.band) || !trips(row.title);
}

/** The safe mode a search is asked with: off only for a person whose YouTube setting is unfiltered and whose ceiling is X. The
 * results are still filtered. */
export function webVideoSearchMode(viewer: WebViewer): "strict" | "off" {
  const person = personFor(viewer);
  if (!person) return "strict";
  const pass = passForPerson(person);
  return pass.ceiling.web === 4 && restrictionOf(person, pass) === "unfiltered" ? "off" : "strict";
}

/** The server's own record of one id, or null when it has none. */
export type WebVideoLookup = (videoId: string, person: PersonRow) => WebVideo | null | Promise<WebVideo | null>;

export type WebVideoEnv = { Variables: AppEnv["Variables"] & { webVideo: WebVideo } };

const GUARD = Symbol.for("maipai.webVideoGuard");
/** The app whose grant an id route, or a signed address, is served under. */
export type WebVideoUse = "video" | "audio";
export const isWebVideoGuard = (handler: unknown): boolean => typeof handler === "function" && GUARD in handler;

/** A screen the whole room sees: its viewer is whoever is in front of it, not the person its session names. */
export function onSharedScreen(deviceId: string | undefined): boolean {
  const kind = deviceId ? getDeviceById(deviceId)?.kind : undefined;
  return kind === "tv" || kind === "pod";
}

/** The Video app's own access check. Loaded when asked: the app host imports this file, so a top-level import is a cycle. */
async function videoAppAllowed(person: PersonRow): Promise<boolean> {
  return (await import("./appHost")).mediaAppAllowed(person, "video");
}

/** The route guard: runs after `requireAuth`, reads `:videoId`, and sets `webVideo` only when this viewer may have it. An adult
 * whose server record is missing still passes (unfiltered); anyone else does not. */
export function webVideoGuard(lookup: WebVideoLookup, appId: WebVideoUse = "video") {
  const guard = createMiddleware<WebVideoEnv>(async (c, next) => {
    const videoId = c.req.param("videoId") ?? "";
    if (!VIDEO_ID.test(videoId)) return c.json({ error: WEB_VIDEO_GONE }, 404);
    const person = c.get("person");
    // The Video app's own access grant: a person refused the app is refused every id route, signed addresses included.
    if (!(await (appId === "video" ? videoAppAllowed(person) : (await import("./appHost")).mediaAppAllowed(person, appId)))) return c.json({ error: WEB_VIDEO_GONE }, 404);
    const shared = onSharedScreen(c.get("deviceId"));
    const found = await lookup(videoId, person);
    const known = found && found.videoId === videoId ? found : null;
    const viewer = personFor({ person, shared });
    if (!viewer || (!known && !isAdultBand(audienceBand(viewer)))) return c.json({ error: WEB_VIDEO_GONE }, 404);
    const video: WebVideo = known ?? { videoId, channelId: null, title: "" };
    // With no record there is nothing to rate: an adult's id still passes the approved list (a link source names it) and the ceiling.
    if (!judgeFor({ person })(video)) return c.json({ error: WEB_VIDEO_GONE }, 404);
    // Asked only for a video every other rule allows. A minor plays nothing Home cannot check.
    if (!isAdultBand(passForPerson(viewer).band) && getHouseholdSettingValue("youtube.hide_altered_for_minors") !== false && knownAltered(videoId) === undefined) {
      try {
        const related = await getStackClient().youtubeRelated?.({ video: videoId, audience: "child" });
        if (typeof related?.altered !== "boolean") return c.json({ error: WEB_VIDEO_GONE }, 404);
        rememberAltered(videoId, related.altered);
        if (related.altered) return c.json({ error: WEB_VIDEO_GONE }, 404);
      } catch { return c.json({ error: WEB_VIDEO_GONE }, 404); }
    }
    const timeUp = mediaTimeUpRefusal(person);
    if (timeUp) return c.json(timeUp, 403);
    c.set("webVideo", video);
    await next();
  });
  return Object.assign(guard, { [GUARD]: true });
}

/** YT-WATCH-01 page entry point. Uses the route guard's exact judgement and also blocks shared screens and disabled YouTube
 * before creating any Stack session. Returns null for the empty state. */
export async function webWatchEntry(person: PersonRow, deviceId: string | undefined, videoId: string, lookup: WebVideoLookup): Promise<WebVideo | null> {
  if (getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(deviceId) || !(await videoAppAllowed(person))) return null;
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
  const found = await lookup(videoId, person);
  const known = found && found.videoId === videoId ? found : null;
  const viewer = personFor({ person, shared: false });
  if (!viewer || (!known && !isAdultBand(audienceBand(viewer)))) return null;
  const video = known ?? { videoId, channelId: null, title: "" };
  if (!judgeFor({ person })(video) || mediaTimeUpRefusal(person)) return null;
  return video;
}

/** A signed playback address is a bearer capability for players that cannot send Home's cookie (Apple TV). `resolve` verifies the
 * signature and its binding; this then repeats the ordinary judgement on every request, as `webVideoGuard` does. */
export function signedWebVideoGuard(
  lookups: Record<WebVideoUse, WebVideoLookup>,
  resolve: (token: string, videoId: string) => Promise<{ person: PersonRow; deviceId: string | null; use: WebVideoUse } | null>,
) {
  const inner = { video: webVideoGuard(lookups.video), audio: webVideoGuard(lookups.audio, "audio") };
  const guard = createMiddleware<WebVideoEnv>(async (c, next) => {
    const videoId = c.req.param("videoId") ?? "";
    if (getHouseholdSettingValue("youtube.enabled") !== true) return c.json({ error: WEB_VIDEO_GONE }, 404);
    const capability = await resolve(c.req.param("token") ?? "", videoId);
    if (!capability) return c.json({ error: WEB_VIDEO_GONE }, 404);
    c.set("person", capability.person);
    if (capability.deviceId) c.set("deviceId", capability.deviceId);
    return inner[capability.use](c, next);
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

export function webVideoExportRoute(lookup: WebVideoLookup, handler: Handler<WebVideoEnv>, formats: Handler<WebVideoEnv>): Hono<WebVideoEnv> {
  const router = new Hono<WebVideoEnv>();
  router.post("/video/:videoId/export", requireAuth, webVideoGuard(lookup), handler);
  // A page's Download button is a plain link, so the same export also answers a GET, for this hub's own page only.
  router.get("/video/:videoId/export", requireAuth, webVideoGuard(lookup), async (c, next) => c.req.header("sec-fetch-site") === "same-origin" ? next() : c.json({ error: "Open the video on this hub and press Download there." }, 403), handler);
  router.get("/video/:videoId/export/formats", requireAuth, webVideoGuard(lookup), formats);
  return router;
}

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
