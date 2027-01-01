// MEDIA-LIB-01 (docs/design/media-apps-blend-2026-10-17.md, sections 7, 8, 11): the media library's HTTP boundary. Sources (library
// folders) are admin-only to add, remove or rescan; reads are for everyone signed in, filtered by the person's band (a child reads
// only `band_ok: child` items) and by each source's `visible_to`. lib/media/ holds the rules; this file is only the wire.
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import type { PersonRow } from "@/types";
import { getCookie } from "hono/cookie";
import { and, eq, isNull } from "drizzle-orm";
import { hashSessionToken } from "@/lib/session";
import { db, sqlite } from "@/db";
import { mediaItems, mediaSources, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import { apiRouter, errorResponses, respond, refuseWith } from "@/lib/openapi";
import { requireAuth, requireRole } from "@/middleware/auth";
import { MediaItem } from "@maipai/spec/gen/ts/media-item.js";
import { MediaSource } from "@maipai/spec/gen/ts/media-source.js";
import { isMediaAdmin, readableItem, sourceVisibleTo } from "@/lib/media/access";
import { findDuplicates } from "@/lib/media/duplicates";
import { hideItem, itemDetail, listGroups, listItems, removeItem, rowById } from "@/lib/media/items";
import { isScanning, scanRoot, syncMediaScanner, type ScanSummary } from "@/lib/media/scan";
import { serveItemArtwork, serveItemBytes } from "@/lib/media/serve";
import { artistPhotoFile } from "@/lib/media/artistProfiles";
import { createRootSource, listSourcesFor, removeSource, ROOT_KINDS } from "@/lib/media/sources";
import { itemFromRow, sourceFromRow } from "@/lib/media/model";
import { allowedBandsFor, bandAllows, mediaBandOf } from "@/lib/media/band";
import { ceilingFor } from "@/lib/filter/ceiling";
import { passForPerson } from "@/lib/filter/pass";
import { audienceBand } from "@/lib/audience";
import { getStamps, stampAllowed } from "@/lib/filter/stamps";
import { mediaItemLocked } from "@/lib/adultLock";
import { madeFileFor } from "@/lib/media/appHost";
import { MediaProgress } from "@maipai/spec/gen/ts/media-progress.js";
import { MediaCollection } from "@maipai/spec/gen/ts/media-collection.js";
import { extendMediaBudget, mediaBudget, mediaTimeUpRefusal } from "@/lib/media/watchTime";
import { fileIsAdultOnly } from "@/lib/adultLock";
import { correctedStamp, getProgress, getProgressMany, writeProgress, type ProgressWrite, type WriteRefusal } from "@/lib/media/progress";
import { stampMediaById } from "@/lib/filter/ratingsSweep";
import { addItem, createCollection, deleteCollection, listCollections, MADE_KINDS, removeItemFrom, renameCollection, reorderItems, resolveCollection, setPointer, setSharedTo, sharedVisibleTo } from "@/lib/media/collections";
import { createYouTubeSource, enqueueSavedVideo, listYouTubeSources, removeYouTubeSource, updateYouTubeSource } from "@/lib/media/youtubeSaved";
import { getDeviceById } from "@/lib/devices";

function sharedVideoScreen(c: Context): boolean {
  const deviceId = c.get("deviceId") as string | undefined;
  const kind = deviceId ? getDeviceById(deviceId)?.kind : undefined;
  return kind === "tv" || kind === "pod";
}

const PersonId = z.string().regex(/^person-[a-z0-9]{6,}$/);
export const mediaRoutes = apiRouter();

const savedVideoBody = z.object({ url: z.string().min(1).max(2048), kind: z.enum(["video", "audio"]).default("video"), quality: z.number().int().optional(), person_id: PersonId.optional() });
const savedSourceBody = z.object({ url: z.string().min(1).max(2048), kind: z.enum(["link", "channel"]), person_id: PersonId.optional(), label: z.string().max(100).optional(), auto: z.record(z.string(), z.unknown()).optional() });
mediaRoutes.openapi(createRoute({ method: "post", path: "/fetch", tags: ["Media"], summary: "Save a video link through the local AI engine", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: savedVideoBody } } } }, responses: { 202: { content: { "application/json": { schema: z.object({ source: MediaSource, state: z.literal("queued") }) } }, description: "The save has started." }, 400: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "Use an https link from YouTube." }, 403: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "An adult must start a save." } } }), (c) => {
  const body = c.req.valid("json");
  if (sharedVideoScreen(c)) return c.json({ error: "Open Videos on a private screen to save a link." }, 403);
  if (body.kind !== "video") return c.json({ error: "Home can save videos from YouTube links." }, 400);
  const created = createYouTubeSource(c.get("person"), { url: body.url, kind: "link", person_id: body.person_id });
  if (!created.ok) return c.json({ error: created.error }, created.status as 400 | 403);
  void enqueueSavedVideo(c.get("person"), created.source.id, created.source.url!, true).catch(() => undefined);
  return c.json({ source: created.source, state: "queued" as const }, 202);
});

mediaRoutes.openapi(createRoute({ method: "post", path: "/saved-sources", tags: ["Media"], summary: "Follow a channel or save a video link", middleware: [requireAuth] as const, request: { body: { content: { "application/json": { schema: savedSourceBody } } } }, responses: { 201: { content: { "application/json": { schema: MediaSource } }, description: "Source added." }, 400: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "The address is not a supported YouTube link." }, 403: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "An adult must manage followed channels." } } }), (c) => {
  if (sharedVideoScreen(c)) return c.json({ error: "Open Videos on a private screen to manage follows." }, 403);
  const result = createYouTubeSource(c.get("person"), c.req.valid("json"));
  if (!result.ok) return c.json({ error: result.error }, result.status as 400 | 403);
  if (result.source.kind === "link") void enqueueSavedVideo(c.get("person"), result.source.id, result.source.url!, true).catch(() => undefined);
  return c.json(result.source, 201);
});

mediaRoutes.openapi(createRoute({ method: "get", path: "/saved-sources", tags: ["Media"], summary: "List video links and followed channels I manage", middleware: [requireAuth] as const, responses: { 200: { content: { "application/json": { schema: z.array(MediaSource) } }, description: "Managed sources." } } }), (c) => c.json(listYouTubeSources(c.get("person")), 200));

mediaRoutes.openapi(createRoute({ method: "patch", path: "/saved-sources/{id}", tags: ["Media"], summary: "Pause or update a followed channel", middleware: [requireAuth] as const, request: { params: z.object({ id: z.string() }), body: { content: { "application/json": { schema: z.object({ paused: z.boolean().optional(), auto: z.record(z.string(), z.unknown()).optional() }) } } } }, responses: { 200: { content: { "application/json": { schema: MediaSource } }, description: "Source updated." }, 403: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "An adult must manage followed channels." }, 404: { description: "Source not found." } } }), (c) => {
  if (sharedVideoScreen(c)) return c.json({ error: "Open Videos on a private screen to manage follows." }, 403);
  const result = updateYouTubeSource(c.get("person"), c.req.param("id"), c.req.valid("json"));
  return result.ok ? c.json(result.source, 200) : c.json({ error: result.error }, result.status as 403 | 404);
});

mediaRoutes.openapi(createRoute({ method: "delete", path: "/saved-sources/{id}", tags: ["Media"], summary: "Remove a followed channel", middleware: [requireAuth] as const, request: { params: z.object({ id: z.string() }) }, responses: { 200: { content: { "application/json": { schema: z.object({ removed: z.literal(true) }) } }, description: "Source moved to Trash." }, 403: { description: "An adult must manage followed channels." }, 404: { description: "Source not found." } } }), (c) => {
  if (sharedVideoScreen(c)) return c.json({ error: "Open Videos on a private screen to manage follows." }, 403);
  const result = removeYouTubeSource(c.get("person"), c.req.param("id"));
  return result.ok ? c.json({ removed: true as const }, 200) : c.json({ error: result.error }, result.status as 403 | 404);
});

const ItemKind = z.enum(["video", "episode", "film", "track", "podcast_episode", "book", "audiobook", "chapter", "sound"]);

const ScanSummarySchema = z.object({
  scanId: z.string(), sourceId: z.string(), status: z.enum(["ok", "root_missing", "failed"]), added: z.number(), updated: z.number(), unchanged: z.number(), skipped: z.number(),
  errors: z.number(), missing: z.number(), pruned: z.number(), probed: z.number(), guards: z.array(z.string()), startedAt: z.string(), durationMs: z.number(),
});

const SourceView = z.object({
  source: MediaSource,
  item_count: z.number().describe("Live items under this source."),
  scanning: z.boolean(),
  last_scan: ScanSummarySchema.nullable(),
});

/** A source as `actor` may see it. Only an admin sees where a folder lives, the deleted-title archive, the last scan's details,
 * the feed address, who made it and its provenance, and the count of every item; anyone else sees a count of what they may read. */
function sourceView(row: typeof mediaSources.$inferSelect, actor: PersonRow) {
  const source = sourceFromRow(row);
  if (isMediaAdmin(actor)) {
    const count = (sqlite.query("SELECT count(*) AS n FROM media_items WHERE source_id = ? AND deleted_at IS NULL").get(row.id) as { n: number }).n;
    return { source, item_count: count, scanning: isScanning(row.id), last_scan: safeScanSummary(row.lastScanSummary) };
  }
  // One query per source (callers already hold only sources this person may see). An adult reads every live, unhidden item the
  // allowed bands cover, so SQL counts exactly what readableItem would. A minor's read also re-runs the word floor in bandAllows,
  // which SQL cannot express: one SELECT of the band-eligible rows, filtered in memory, still a single query.
  const readable = (() => {
      const rows = db.select().from(mediaItems).where(and(eq(mediaItems.sourceId, row.id), isNull(mediaItems.deletedAt), eq(mediaItems.hidden, false))).all();
      const stamps = getStamps("media_item", rows.map((itemRow) => itemRow.id));
      const pass = passForPerson(actor);
      const ceiling = pass.ceiling.library;
      return rows.filter((itemRow) => {
        try {
          const item = itemFromRow(itemRow);
          return bandAllows(actor, item) && !mediaItemLocked(actor, item) && (ceiling >= 4 || stampAllowed(stamps.get(item.id) ?? null, ceiling, pass.unrated.has("library")));
        } catch { return false; }
      }).length;
    })();
  const shown = { ...source, root: source.root ? { ...source.root, path: "" } : null, archive: [], url: null, owner_person_id: null, provenance: "hub" };
  return { source: shown, item_count: readable, scanning: isScanning(row.id), last_scan: null };
}

function safeScanSummary(value: string | null): ScanSummary | null {
  if (!value) return null;
  try { return JSON.parse(value) as ScanSummary; } catch { return null; }
}

// ---- sources ----

const listSourcesRoute = createRoute({
  method: "get",
  path: "/sources",
  tags: ["Media"],
  summary: "The library folders I may see. An admin also sees where each lives and how the last scan went",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(SourceView) } }, description: "Live sources visible to me." }, ...errorResponses({ 401: "Not signed in" }) },
});
mediaRoutes.openapi(listSourcesRoute, (c) => {
  const actor = c.get("person");
  const visible = new Set(listSourcesFor((source) => sourceVisibleTo(source, actor)).map((source) => source.id));
  const rows = db.select().from(mediaSources).all().filter((row) => visible.has(row.id));
  return c.json(rows.map((row) => sourceView(row, actor)), 200);
});

const addRootRoute = createRoute({
  method: "post",
  path: "/sources",
  tags: ["Media"],
  summary: "Add a library folder (a root): a folder on this computer or on a mounted network share. Roots may not overlap",
  middleware: [requireRole("owner", "admin")] as const,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            label: z.string().min(1).max(80),
            path: z.string().min(1).describe("The full path of the folder, starting with /."),
            mount_id: z.string().nullable().optional().describe("A network share set up under Settings, System, Storage and backups, when the folder is on one."),
            kinds: z.array(z.enum(ROOT_KINDS)).min(1).describe("What the folder holds."),
            visible_to: z.union([z.literal("household"), z.array(PersonId)]).optional(),
            poll_minutes: z.number().int().min(5).max(1440).optional(),
            prune: z.boolean().optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: { content: { "application/json": { schema: SourceView } }, description: "Added; the first scan starts in the background." },
    ...errorResponses({ 400: "Not a folder, or nothing said about what it holds", 403: "Owner or admin only", 404: "No such network share", 409: "Overlaps a folder that is already scanned" }),
  },
});
mediaRoutes.openapi(addRootRoute, (c) => {
  const body = c.req.valid("json");
  const result = createRootSource(c.get("person"), { label: body.label, path: body.path, mountId: body.mount_id ?? null, kinds: body.kinds, visibleTo: body.visible_to, pollMinutes: body.poll_minutes, prune: body.prune });
  if (!result.ok) return respond(c, result);
  syncMediaScanner();
  trackBackgroundWork(scanRoot(result.source.id).catch(() => undefined));
  return c.json(sourceView(db.select().from(mediaSources).where(eq(mediaSources.id, result.source.id)).get()!, c.get("person")), 201);
});

const removeSourceRoute = createRoute({
  method: "delete",
  path: "/sources/{id}",
  tags: ["Media"],
  summary: "Take a library folder out of use. Its titles are hidden and kept for 30 days; no file on the disk is touched",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: z.object({ id: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Removed." }, ...errorResponses({ 403: "Owner or admin only", 404: "No such folder" }) },
});
mediaRoutes.openapi(removeSourceRoute, (c) => {
  const result = removeSource(c.req.valid("param").id);
  if (!result.ok) return c.json({ error: result.error }, 404);
  syncMediaScanner();
  return c.json({ success: true as const }, 200);
});

const rescanRoute = createRoute({
  method: "post",
  path: "/sources/{id}/rescan",
  tags: ["Media"],
  summary: "Scan a library folder now. A scan already running is joined, not doubled",
  middleware: [requireRole("owner", "admin")] as const,
  request: {
    params: z.object({ id: z.string() }),
    body: { content: { "application/json": { schema: z.object({ force: z.boolean().optional().describe("Read every file again, not only the new and changed ones.") }) } }, required: false },
  },
  responses: { 202: { content: { "application/json": { schema: z.object({ scanning: z.literal(true) }) } }, description: "Started." }, ...errorResponses({ 403: "Owner or admin only", 404: "No such folder" }) },
});
mediaRoutes.openapi(rescanRoute, async (c) => {
  const { id } = c.req.valid("param");
  const row = db.select().from(mediaSources).where(eq(mediaSources.id, id)).get();
  if (!row || row.deletedAt || row.kind !== "root") return c.json({ error: "That folder is not in the library." }, 404);
  const body = c.req.valid("json") as { force?: boolean } | undefined;
  trackBackgroundWork(scanRoot(id, { force: body?.force === true }).catch(() => undefined));
  return c.json({ scanning: true as const }, 202);
});

// ---- items ----

const PageSchema = z.object({ items: z.array(MediaItem), total: z.number(), next_offset: z.number().nullable() });

const listItemsRoute = createRoute({
  method: "get",
  path: "/items",
  tags: ["Media"],
  summary: "Titles in the library, one kind at a time, in pages. A child sees only the titles cleared for a child",
  middleware: [requireAuth] as const,
  request: {
    query: z.object({
      kind: ItemKind.optional(),
      source_id: z.string().optional(),
      parent_id: z.string().optional().describe("The parts of a folder audiobook."),
      series: z.string().optional(), album: z.string().optional(), q: z.string().max(200).optional(),
      sort: z.enum(["default", "title", "added"]).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    }),
  },
  responses: { 200: { content: { "application/json": { schema: PageSchema } }, description: "One page." }, ...errorResponses({ 401: "Not signed in" }) },
});
mediaRoutes.openapi(listItemsRoute, (c) => {
  const q = c.req.valid("query");
  return c.json(listItems(c.get("person"), { kind: q.kind, sourceId: q.source_id, parentId: q.parent_id, series: q.series, album: q.album, q: q.q, sort: q.sort, limit: q.limit, offset: q.offset }), 200);
});

const DetailSchema = z.object({
  item: MediaItem,
  parts: z.array(MediaItem).describe("The files of a folder audiobook, in order."),
  linked: z.array(MediaItem).describe("The book or audiobook of the same title in the same folder: offer Listen and Read on one page."),
  page_count: z.number().nullable().describe("A PDF's page count."),
});
const idParam = z.object({ id: z.string() });

const getItemRoute = createRoute({
  method: "get",
  path: "/items/{id}",
  tags: ["Media"],
  summary: "One title with its parts and linked edition",
  middleware: [requireAuth] as const,
  request: { params: idParam },
  responses: { 200: { content: { "application/json": { schema: DetailSchema } }, description: "Found." }, ...errorResponses({ 401: "Not signed in", 404: "No such title, or not one I may see" }) },
});
mediaRoutes.openapi(getItemRoute, (c) => {
  const actor = c.get("person");
  const item = readableItem(actor, c.req.valid("param").id);
  if (!item) {
    const id = c.req.valid("param").id;
    const made = madeFileFor(actor, "audio", id) ?? madeFileFor(actor, "video", id);
    if (!made) return c.json({ error: "That title is not in the library." }, 404);
    return c.json({ item: { id: made.id, kind: made.kind === "audio" ? "track" : "video", title: made.name }, parts: [], linked: [], page_count: null } as never, 200);
  }
  return c.json(itemDetail(actor, item), 200);
});

const patchItemRoute = createRoute({
  method: "patch",
  path: "/items/{id}",
  tags: ["Media"],
  summary: "An adult hides a title, or marks who may see it. A title an adult has marked keeps that mark through rescans",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: idParam, body: { content: { "application/json": { schema: z.object({ hidden: z.boolean().optional(), band_ok: z.enum(["child", "teen", "adult"]).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: MediaItem } }, description: "Updated." }, ...errorResponses({ 403: "Owner or admin only", 404: "No such title" }) },
});
mediaRoutes.openapi(patchItemRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const row = rowById(id);
  if (!row || row.deletedAt) return c.json({ error: "That title is not in the library." }, 404);
  if (body.hidden !== undefined) hideItem(id, body.hidden);
  if (body.band_ok !== undefined) db.update(mediaItems).set({ bandOk: body.band_ok, verifiedByPersonId: actor.id, hlc: nextHlc() }).where(eq(mediaItems.id, id)).run();
  if (body.band_ok !== undefined) stampMediaById(id); // RATE-INGEST-01: an adult changed who may see it, so the stored rating follows
  return c.json(itemFromRow(rowById(id)!), 200);
});

const deleteItemRoute = createRoute({
  method: "delete",
  path: "/items/{id}",
  tags: ["Media"],
  summary: "Remove a title from the library. It stays gone after a rescan; the file on the disk is not touched",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: idParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Removed." }, ...errorResponses({ 403: "Owner or admin only", 404: "No such title" }) },
});
mediaRoutes.openapi(deleteItemRoute, (c) => {
  if (!removeItem(c.req.valid("param").id)) return c.json({ error: "That title is not in the library." }, 404);
  return c.json({ success: true as const }, 200);
});

// ---- bytes and artwork ----

const contentRoute = createRoute({
  method: "get",
  path: "/items/{id}/content",
  tags: ["Media"],
  summary: "The title's own file, with Range support, in its own media type (no transcoding)",
  middleware: [requireAuth] as const,
  request: { params: idParam },
  responses: {
    200: { content: { "application/octet-stream": { schema: z.string() } }, description: "The whole file." },
    206: { content: { "application/octet-stream": { schema: z.string() } }, description: "The requested range." },
    ...errorResponses({ 401: "Not signed in", 403: "Screen time is done for today (code media_time_up)", 404: "No such title, or its file is not there right now", 416: "Range not satisfiable", 422: "A folder audiobook: play its parts" }),
  },
});
mediaRoutes.openapi(contentRoute, async (c) => {
  const actor = c.get("person");
  const item = readableItem(actor, c.req.valid("param").id);
  if (!item) return c.json({ error: "That title is not in the library." }, 404);
  const timeUp = mediaTimeUpRefusal(actor);
  if (timeUp) return c.json(timeUp, 403);
  const served = await serveItemBytes(actor, item, c.req.header("Range"));
  if (served instanceof Response) return served as never;
  return refuseWith(c, served);
});

const artworkRoute = createRoute({
  method: "get",
  path: "/items/{id}/artwork",
  tags: ["Media"],
  summary: "The title's picture: a poster, cover or embedded album art",
  middleware: [requireAuth] as const,
  request: { params: idParam },
  responses: { 200: { content: { "image/*": { schema: z.string() } }, description: "The picture." }, ...errorResponses({ 401: "Not signed in", 404: "No such title, or no picture" }) },
});
mediaRoutes.openapi(artworkRoute, async (c) => {
  const actor = c.get("person");
  const item = readableItem(actor, c.req.valid("param").id);
  if (!item) return c.json({ error: "That title is not in the library." }, 404);
  const served = await serveItemArtwork(actor, item);
  if (served instanceof Response) return served as never;
  return refuseWith(c, served);
});

const artistPhotoRoute = createRoute({
  method: "get",
  path: "/artists/{id}/photo",
  tags: ["Media"],
  summary: "The kept Wikimedia photo of an artist the signed-in person has songs by",
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: { 200: { content: { "image/*": { schema: z.string() } }, description: "The photo." }, ...errorResponses({ 401: "Not signed in", 404: "No kept photo for this artist" }) },
});
mediaRoutes.openapi(artistPhotoRoute, async (c) => {
  const actor = c.get("person");
  const id = c.req.valid("param").id.toLowerCase();
  // Only a person who can read a song by this artist sees the photo; the page is the only caller.
  const songs = db.select({ id: mediaItems.id }).from(mediaItems).where(and(eq(mediaItems.musicbrainzArtistId, id), isNull(mediaItems.deletedAt))).limit(50).all();
  const readable = songs.some((song) => readableItem(actor, song.id) !== null);
  const photo = readable ? artistPhotoFile(id) : null;
  if (!photo) return c.json({ error: "There is no photo for this artist. The artist page shows the cover instead." }, 404);
  return new Response(Bun.file(photo.path), { status: 200, headers: { "content-type": photo.mime, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" } }) as never;
});

// ---- groups and duplicates ----

const GroupSchema = z.object({ key: z.string(), count: z.number(), sample_id: z.string().describe("A title to take artwork from."), year: z.number().nullable(), subtitle: z.string().nullable() });
const groupsRoute = createRoute({
  method: "get",
  path: "/groups",
  tags: ["Media"],
  summary: "Shows (by series), albums, authors or artists: one row each",
  middleware: [requireAuth] as const,
  request: { query: z.object({ by: z.enum(["series", "album", "author", "artist"]), kind: ItemKind.optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.array(GroupSchema) } }, description: "The groups." }, ...errorResponses({ 401: "Not signed in" }) },
});
mediaRoutes.openapi(groupsRoute, (c) => {
  const q = c.req.valid("query");
  return c.json(listGroups(c.get("person"), q.by, q.kind), 200);
});

const duplicatesRoute = createRoute({
  method: "get",
  path: "/duplicates",
  tags: ["Media"],
  summary: "Titles that appear in more than one place with the same size, length and name. Reported only: nothing is changed",
  middleware: [requireRole("owner", "admin")] as const,
  responses: {
    200: {
      content: { "application/json": { schema: z.array(z.object({ key: z.string(), title: z.string(), size: z.number(), duration_s: z.number().nullable(), items: z.array(z.object({ id: z.string(), kind: ItemKind, location: z.any(), source_id: z.string(), source_label: z.string().nullable() })) })) } },
      description: "Duplicate groups, largest first.",
    },
    ...errorResponses({ 403: "Owner or admin only" }),
  },
});
mediaRoutes.openapi(duplicatesRoute, (c) => c.json(findDuplicates(), 200));


/** The metering cursor key: the authenticated session cookie (hashed). requireAuth guarantees it; never read from the body. */
function meterKeyOf(c: Context): string {
  const session = getCookie(c, "session");
  return session ? `s:${hashSessionToken(session)}` : "-";
}

// ---- private daily media budget ----
const BudgetSchema = z.object({ limit_min: z.number(), used_min: z.number(), left_min: z.number(), exhausted: z.boolean() });
const BudgetReadSchema = BudgetSchema.extend({ line: z.string().nullable().describe("What the player shows when time is up and the hub refuses playback (a child or teen); null otherwise. Players pause only when it is set.") });
const budgetRoute = createRoute({
  method: "get", path: "/budget", tags: ["Media"], summary: "My daily media minutes across all screens",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: BudgetReadSchema } }, description: "Zero limit means unlimited." }, ...errorResponses({ 401: "Sign in to read your budget" }) },
});
mediaRoutes.openapi(budgetRoute, (c) => {
  const person = c.get("person");
  // The line is the refusal's own words, so it is set exactly when the hub refuses (a minor whose time is up; an adult's limit is advisory).
  return c.json({ ...mediaBudget(person.id), line: mediaTimeUpRefusal(person)?.error ?? null }, 200);
});

const extendBudgetRoute = createRoute({
  method: "post", path: "/budget/{personId}/extend", tags: ["Media"], summary: "Add media minutes for today only",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: z.object({ personId: z.string() }), body: { content: { "application/json": { schema: z.object({ minutes: z.number().int().min(1).max(1440) }) } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Minutes added. The person's own budget read shows the new limit." }, ...errorResponses({ 400: "Choose whole minutes from 1 to 1440", 403: "Ask a grown-up to add minutes", 404: "Pick a person from People and try again" }) },
});
mediaRoutes.openapi(extendBudgetRoute, (c) => {
  const { personId } = c.req.valid("param");
  if (!db.select({ id: people.id }).from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get()) {
    return c.json({ error: "That person was not found. Open People and pick them again." }, 404);
  }
  extendMediaBudget(personId, c.req.valid("json").minutes);
  // No person's usage is returned to the admin who extended the allowance.
  return c.json({ success: true as const }, 200);
}, (result, c) => {
  if (!result.success) return c.json({ error: "Those minutes could not be added. Choose a whole number from 1 to 1440 and try again." }, 400);
});

// ---- progress (MEDIA-PROGRESS-01, design section 10) ----
// A person reads and writes only their own rows. The merge is lib/media/progress.ts's `mergeProgress`: newest wins by the server stamp
// after skew correction, a rewind applies when newer, `completed` is a latch, marks union, a minor's row is written only from their
// own screen.

const PositionSchema = z.union([
  z.object({ seconds: z.number().min(0) }).strict(),
  z.object({ locator: z.object({ kind: z.enum(["cfi", "page"]), cfi: z.string().nullable().optional(), page: z.number().int().min(1).nullable().optional(), spine_index: z.number().int().min(0).nullable().optional(), block_index: z.number().int().min(0).nullable().optional() }).strict(), percent: z.number().min(0).max(100) }).strict(),
]);
const MarkSchema = z.object({ at_s: z.number().min(0), label: z.string().max(200).nullable().optional() });
const WriteBody = z.object({
  position: PositionSchema,
  duration_s: z.number().min(0).nullable().optional(),
  completed: z.boolean().optional().describe("true: the person says it is done (a book). false: the person clears it."),
  event: z.enum(["play", "skip", "finish"]).optional().describe("One thing that happened: a play started, a skip, or a finish. Each adds one."),
  counts: z.object({ plays: z.number().int().min(0).optional(), skips: z.number().int().min(0).optional(), finishes: z.number().int().min(0).optional() }).optional().describe("Absolute counts as the device knows them (an offline batch); the larger wins."),
  marks: z.array(MarkSchema).max(500).optional(),
  device_id: z.string().regex(/^device-[a-z0-9]{6,}$/).nullable().optional(),
  sampled_at: z.string().datetime().optional().describe("The device's clock when it read the position."),
  client_now: z.string().datetime().optional().describe("The device's clock when it sent this, so the hub can correct for a clock that is off."),
  immediate: z.boolean().optional().describe("Store now (pause, seek, unload). A playing title's 10-second ticks are coalesced into one row."),
});
type WriteBodyType = z.infer<typeof WriteBody>;

function writeFrom(body: WriteBodyType, serverNow: Date): ProgressWrite {
  return {
    position: body.position as ProgressWrite["position"], duration_s: body.duration_s, completed: body.completed, counts: body.counts, marks: body.marks?.map((m) => ({ at_s: m.at_s, label: m.label ?? null })),
    events: body.event ? { [body.event]: true } : undefined, device_id: body.device_id ?? null, stamp: correctedStamp({ sampledAt: body.sampled_at, clientNow: body.client_now, serverNow }),
  };
}

const REFUSAL_LINES: Record<WriteRefusal, string> = {
  other_persons_device: "This screen belongs to someone else, so it cannot save your place. Sign in on your own screen.",
  no_such_title: "That title is not in the library.",
  wrong_position_shape: "A book saves a place in the text; everything else saves seconds.",
};

const putProgressRoute = createRoute({
  method: "put",
  path: "/progress/{media_id}",
  tags: ["Media"],
  summary: "Save my place in a title. The hub merges it with what is stored: the newest wins, a finished title stays finished",
  middleware: [requireAuth] as const,
  request: { params: z.object({ media_id: z.string() }), body: { content: { "application/json": { schema: WriteBody } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ budget: BudgetSchema, progress: MediaProgress, applied: z.boolean().describe("false: a newer place was already stored; only counts, marks and a finish were merged.") }) } }, description: "The row as it now stands." },
    ...errorResponses({ 401: "Not signed in", 403: "This screen belongs to someone else", 404: "No such title, or not one I may see", 422: "Wrong kind of position for this title" }),
  },
});
mediaRoutes.openapi(putProgressRoute, (c) => {
  const actor = c.get("person");
  const body = c.req.valid("json");
  const item = readableItem(actor, c.req.valid("param").media_id);
  // ADULT-LOCK-05: nothing is saved for an adult-only item (no place, no history); the answer is the same as for a title that is not there.
  if (!item || fileIsAdultOnly((item.location as { file_id?: string }).file_id ?? item.id)) return c.json({ error: REFUSAL_LINES.no_such_title }, 404);
  const now = new Date();
  const outcome = writeProgress(actor, item, writeFrom(body, now), { now, immediate: body.immediate, meterKey: meterKeyOf(c) });
  if (!outcome.ok) return c.json({ error: REFUSAL_LINES[outcome.refusal] }, outcome.refusal === "other_persons_device" ? 403 : 422);
  return c.json({ progress: outcome.progress, applied: outcome.positionApplied, budget: outcome.budget! }, 200);
});

const batchRoute = createRoute({
  method: "post",
  path: "/progress/batch",
  tags: ["Media"],
  summary: "Save many places at once, such as the ones a phone kept while it was offline. Each is merged by the same rule as a single save",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: z.object({ client_now: z.string().datetime().optional(), writes: z.array(WriteBody.extend({ media_id: z.string() })).min(1).max(500) }) } } } },
  responses: {
    200: {
      content: { "application/json": { schema: z.object({ results: z.array(z.object({ media_id: z.string(), status: z.enum(["applied", "older", "refused", "unknown_title"]), reason: z.string().nullable(), progress: MediaProgress.nullable(), budget: BudgetSchema.optional() })) }) } },
      description: "One result per write, in order. `older` means a newer place was already stored.",
    },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
mediaRoutes.openapi(batchRoute, (c) => {
  const actor = c.get("person");
  const { writes, client_now } = c.req.valid("json");
  const now = new Date();
  const results = writes.map((entry) => {
    const item = readableItem(actor, entry.media_id);
    if (!item) return { media_id: entry.media_id, status: "unknown_title" as const, reason: REFUSAL_LINES.no_such_title, progress: null };
    const outcome = writeProgress(actor, item, writeFrom({ ...entry, client_now: entry.client_now ?? client_now }, now), { now, immediate: true, meterKey: meterKeyOf(c) });
    if (!outcome.ok) return { media_id: entry.media_id, status: "refused" as const, reason: REFUSAL_LINES[outcome.refusal], progress: null };
    return { media_id: entry.media_id, status: outcome.positionApplied ? ("applied" as const) : ("older" as const), reason: null, progress: outcome.progress, budget: outcome.budget };
  });
  return c.json({ results }, 200);
});

const getProgressRoute = createRoute({
  method: "get",
  path: "/progress/{media_id}",
  tags: ["Media"],
  summary: "My place in one title",
  middleware: [requireAuth] as const,
  request: { params: z.object({ media_id: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ progress: MediaProgress.nullable() }) } }, description: "Null when I have not started it." }, ...errorResponses({ 401: "Not signed in", 404: "No such title" }) },
});
mediaRoutes.openapi(getProgressRoute, (c) => {
  const actor = c.get("person");
  const item = readableItem(actor, c.req.valid("param").media_id);
  if (!item) return c.json({ error: REFUSAL_LINES.no_such_title }, 404);
  return c.json({ progress: getProgress(actor.id, item.id) }, 200);
});

const manyProgressRoute = createRoute({
  method: "get",
  path: "/progress",
  tags: ["Media"],
  summary: "My places in several titles at once (up to 100), for the bars on a shelf",
  middleware: [requireAuth] as const,
  request: { query: z.object({ ids: z.string().min(1).describe("Title ids, comma separated.") }) },
  responses: { 200: { content: { "application/json": { schema: z.array(MediaProgress) } }, description: "The ones I have started." }, ...errorResponses({ 401: "Not signed in" }) },
});
mediaRoutes.openapi(manyProgressRoute, (c) => {
  const actor = c.get("person");
  const ids = [...new Set(c.req.valid("query").ids.split(",").map((id) => id.trim()).filter(Boolean))].slice(0, 100);
  const readable = ids.filter((id) => readableItem(actor, id) !== null);
  return c.json(getProgressMany(actor.id, readable), 200);
});

// ---- collections ----

const CollectionId = z.object({ id: z.string().describe("A collection id, or liked, watch_later or queue for mine.") });

const listCollectionsRoute = createRoute({
  method: "get",
  path: "/collections",
  tags: ["Media"],
  summary: "My collections: liked, watch later and up next always exist; playlists, watchlists and pins when I make them",
  middleware: [requireAuth] as const,
  request: { query: z.object({ kind: z.enum(["liked", "watch_later", "queue", "playlist", "watchlist", "pins"]).optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.array(MediaCollection) } }, description: "Mine." }, ...errorResponses({ 401: "Not signed in" }) },
});
mediaRoutes.openapi(listCollectionsRoute, (c) => c.json(listCollections(c.get("person").id, c.req.valid("query").kind).map((collection) => visibleView(c.get("person"), collection)), 200));

const sharedCollectionsRoute = createRoute({
  method: "get",
  path: "/collections/shared",
  tags: ["Media"],
  summary: "Collections other people shared with me or with the household",
  middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(MediaCollection) } }, description: "Shared with me." }, ...errorResponses({ 401: "Not signed in" }) },
});
mediaRoutes.openapi(sharedCollectionsRoute, (c) => c.json(sharedVisibleTo(c.get("person")).map((collection) => visibleView(c.get("person"), collection)), 200));

/** A collection as this person may see it: titles they may not read (the band, a removed folder) are left out. */
function visibleView(actor: Parameters<typeof readableItem>[0], collection: ReturnType<typeof listCollections>[number]) {
  const items = collection.items.flatMap((entry) => {
    if (!entry.media_id && !entry.file_id) {
      console.warn("[media] skipped collection entry without a media or file id", collection.id);
      return [];
    }
    if (entry.file_id) return madeFileFor(actor, "video", entry.file_id) || madeFileFor(actor, "audio", entry.file_id) ? [entry] : [];
    return readableItem(actor, entry.media_id!) ? [entry] : [];
  });
  return items.length === collection.items.length ? collection : { ...collection, items };
}

const makeCollectionRoute = createRoute({
  method: "post",
  path: "/collections",
  tags: ["Media"],
  summary: "Make a playlist, a watchlist or a set of pins",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: z.object({ kind: z.enum(MADE_KINDS), title: z.string().min(1).max(100) }) } } } },
  responses: { 201: { content: { "application/json": { schema: MediaCollection } }, description: "Made." }, ...errorResponses({ 401: "Not signed in" }) },
});
mediaRoutes.openapi(makeCollectionRoute, (c) => {
  const body = c.req.valid("json");
  return c.json(createCollection(c.get("person").id, body.kind, body.title), 201);
});

const getCollectionRoute = createRoute({
  method: "get",
  path: "/collections/{id}",
  tags: ["Media"],
  summary: "One collection of mine, or one shared with me",
  middleware: [requireAuth] as const,
  request: { params: CollectionId },
  responses: { 200: { content: { "application/json": { schema: MediaCollection } }, description: "Found." }, ...errorResponses({ 401: "Not signed in", 404: "No such collection" }) },
});
mediaRoutes.openapi(getCollectionRoute, (c) => {
  const actor = c.get("person");
  const { id } = c.req.valid("param");
  const own = resolveCollection(actor.id, id);
  const found = own ?? sharedVisibleTo(actor).find((collection) => collection.id === id) ?? null;
  return found ? c.json(visibleView(actor, found), 200) : c.json({ error: "That collection is not there." }, 404);
});

const patchCollectionRoute = createRoute({
  method: "patch",
  path: "/collections/{id}",
  tags: ["Media"],
  summary: "Rename one of my collections, move its queue pointer, or choose who it is shared with (nobody, the household, or people)",
  middleware: [requireAuth] as const,
  request: { params: CollectionId, body: { content: { "application/json": { schema: z.object({ title: z.string().min(1).max(100).optional(), pointer: z.number().int().min(0).nullable().optional(), shared_to: z.union([z.null(), z.literal("household"), z.array(PersonId)]).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: MediaCollection } }, description: "Updated." }, ...errorResponses({ 401: "Not signed in", 404: "No such collection of mine" }) },
});
mediaRoutes.openapi(patchCollectionRoute, (c) => {
  const actor = c.get("person");
  let collection = resolveCollection(actor.id, c.req.valid("param").id);
  if (!collection || collection.person_id !== actor.id) return c.json({ error: "That collection is not there." }, 404);
  const body = c.req.valid("json");
  if (body.title !== undefined) collection = renameCollection(collection, body.title);
  if (body.pointer !== undefined) collection = setPointer(collection, body.pointer);
  if (body.shared_to !== undefined) collection = setSharedTo(collection, body.shared_to);
  return c.json(collection, 200);
});

const deleteCollectionRoute = createRoute({
  method: "delete",
  path: "/collections/{id}",
  tags: ["Media"],
  summary: "Delete a playlist, watchlist or pins of mine. Liked, watch later and up next stay",
  middleware: [requireAuth] as const,
  request: { params: CollectionId },
  responses: { 200: { content: { "application/json": { schema: z.object({ success: z.literal(true) }) } }, description: "Deleted." }, ...errorResponses({ 401: "Not signed in", 404: "No such collection of mine", 409: "One of the three that always exist" }) },
});
mediaRoutes.openapi(deleteCollectionRoute, (c) => {
  const actor = c.get("person");
  const collection = resolveCollection(actor.id, c.req.valid("param").id);
  if (!collection || collection.person_id !== actor.id) return c.json({ error: "That collection is not there." }, 404);
  if (!deleteCollection(collection)) return c.json({ error: "Liked, watch later and up next are always there. Clear them instead." }, 409);
  return c.json({ success: true as const }, 200);
});

const addToCollectionRoute = createRoute({
  method: "post",
  path: "/collections/{id}/items",
  tags: ["Media"],
  summary: "Add a title to one of my collections (a title already there only has its status updated)",
  middleware: [requireAuth] as const,
  request: { params: CollectionId, body: { content: { "application/json": { schema: z.object({ media_id: z.string(), at: z.number().int().min(0).optional(), status: z.enum(["want", "watching", "completed"]).nullable().optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: MediaCollection } }, description: "Updated." }, ...errorResponses({ 401: "Not signed in", 404: "No such collection of mine, or no such title" }) },
});
mediaRoutes.openapi(addToCollectionRoute, (c) => {
  const actor = c.get("person");
  const collection = resolveCollection(actor.id, c.req.valid("param").id);
  if (!collection || collection.person_id !== actor.id) return c.json({ error: "That collection is not there." }, 404);
  const body = c.req.valid("json");
  if (!readableItem(actor, body.media_id)) return c.json({ error: REFUSAL_LINES.no_such_title }, 404);
  return c.json(addItem(collection, body.media_id, { at: body.at, status: body.status ?? undefined }), 200);
});

const reorderRoute = createRoute({
  method: "put",
  path: "/collections/{id}/items",
  tags: ["Media"],
  summary: "Put the titles of one of my collections in a new order",
  middleware: [requireAuth] as const,
  request: { params: CollectionId, body: { content: { "application/json": { schema: z.object({ media_ids: z.array(z.string()).max(5000) }) } } } },
  responses: { 200: { content: { "application/json": { schema: MediaCollection } }, description: "Reordered." }, ...errorResponses({ 401: "Not signed in", 404: "No such collection of mine" }) },
});
mediaRoutes.openapi(reorderRoute, (c) => {
  const actor = c.get("person");
  const collection = resolveCollection(actor.id, c.req.valid("param").id);
  if (!collection || collection.person_id !== actor.id) return c.json({ error: "That collection is not there." }, 404);
  return c.json(visibleView(actor, reorderItems(collection, c.req.valid("json").media_ids)), 200);
});

const removeFromCollectionRoute = createRoute({
  method: "delete",
  path: "/collections/{id}/items/{media_id}",
  tags: ["Media"],
  summary: "Take a title out of one of my collections",
  middleware: [requireAuth] as const,
  request: { params: CollectionId.extend({ media_id: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: MediaCollection } }, description: "Updated." }, ...errorResponses({ 401: "Not signed in", 404: "No such collection of mine" }) },
});
mediaRoutes.openapi(removeFromCollectionRoute, (c) => {
  const actor = c.get("person");
  const { id, media_id } = c.req.valid("param");
  const collection = resolveCollection(actor.id, id);
  if (!collection || collection.person_id !== actor.id) return c.json({ error: "That collection is not there." }, 404);
  return c.json(visibleView(actor, removeItemFrom(collection, media_id)), 200);
});
