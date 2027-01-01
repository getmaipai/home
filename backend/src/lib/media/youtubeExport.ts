import { copyFileSync, existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { attachments, mediaItems, mediaSources, people } from "@/db/schema";
import { attachmentFilePath } from "@/lib/attachments";
import { makeDir } from "@/lib/classFolders";
import { isOwnerOrAdmin } from "@/lib/access";
import { readableItem } from "@/lib/media/access";
import { filterWebVideos, type WebViewer } from "@/lib/media/webWatch";
import { itemFromRow } from "@/lib/media/model";
import { getProgress } from "@/lib/media/progress";
import { getStamp } from "@/lib/filter/stamps";
import { getHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

export type YouTubeExportVideo = { id: string; title: string; publishedAt: string | null; extension: string; sourcePath: string; thumbnail?: Uint8Array | null; subtitles?: Array<{ language: string; text: string }> };
export type YouTubeExportChannel = { name: string; videos: YouTubeExportVideo[] };
/** `sources` holds the size and change time each copied video was made from, so an unchanged one is not copied again. */
export type ExportManifest = { version: 1; files: string[]; sources?: Record<string, string> };
const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
const safe = (s: string) => s.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().replace(/[. ]+$/g, "") || "YouTube";
function inside(root: string, target: string): boolean { const r = relative(root, target); return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r)); }
function safeManifestPath(root: string, rel: string): string {
  if (!rel || isAbsolute(rel) || rel.split(/[\\/]/).some((part) => part === ".." || part === "." || part === "")) throw new Error("YouTube export manifest contains an unsafe path.");
  const target = resolve(root, rel);
  if (!inside(root, target)) throw new Error("YouTube export manifest contains an unsafe path.");
  return target;
}
function crossesSymlink(root: string, target: string): boolean {
  let cursor = root;
  for (const part of relative(root, target).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) return true;
  }
  return false;
}

/** Build Plex/Jellyfin local TV agent files under one admin-selected existing directory. */
export function youtubeExportPlan(channels: YouTubeExportChannel[]): Array<{ path: string; sourcePath?: string; bytes?: Uint8Array }> {
  const out: Array<{ path: string; sourcePath?: string; bytes?: Uint8Array }> = [];
  // Two followers of one channel are one show: one folder, each video once.
  const shows = new Map<string, YouTubeExportChannel>();
  for (const channel of channels) {
    const show = safe(channel.name);
    const merged = shows.get(show) ?? { name: channel.name, videos: [] };
    merged.videos.push(...channel.videos.filter((video) => !merged.videos.some((seen) => seen.id === video.id)));
    shows.set(show, merged);
  }
  for (const [show, channel] of shows) {
    out.push({ path: `${show}/tvshow.nfo`, bytes: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<tvshow><title>${xml(channel.name)}</title></tvshow>`) });
    const sorted = [...channel.videos].sort((a,b) => (a.publishedAt ?? "").localeCompare(b.publishedAt ?? "") || a.id.localeCompare(b.id));
    const perDay = new Map<string, number>();
    sorted.forEach((v) => {
      // Month, day and the order within that day: a number that does not move when older videos are cleaned up.
      const day = v.publishedAt && /^\d{4}-\d{2}-\d{2}/.test(v.publishedAt) ? v.publishedAt.slice(5, 10).replace("-", "") : "0000";
      const order = (perDay.get(`${v.publishedAt?.slice(0, 4)}${day}`) ?? 0) + 1;
      perDay.set(`${v.publishedAt?.slice(0, 4)}${day}`, order);
      const episode = `${day}${String(order).padStart(2, "0")}`;
      const year = v.publishedAt && /^\d{4}/.test(v.publishedAt) ? v.publishedAt.slice(0,4) : "Unknown";
      const season = `Season ${year}`;
      const ext = safe(v.extension.replace(/^\./,"")) || "mp4";
      const file = `${show} - S${year}E${episode} - ${safe(v.title)} [${safe(v.id)}].${ext}`;
      const base = `${show}/${season}/${file}`;
      out.push({ path: base, sourcePath: v.sourcePath });
      out.push({ path: `${base.slice(0, -ext.length - 1)}.nfo`, bytes: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<episodedetails><title>${xml(v.title)}</title><showtitle>${xml(channel.name)}</showtitle><season>${xml(year)}</season><episode>${Number(episode)}</episode><uniqueid>${xml(v.id)}</uniqueid><aired>${xml(v.publishedAt?.slice(0,10) ?? "")}</aired></episodedetails>`) });
      if (v.thumbnail) out.push({ path: `${base.slice(0, -ext.length - 1)}-thumb.jpg`, bytes: v.thumbnail });
      for (const sub of v.subtitles ?? []) out.push({ path: `${base.slice(0, -ext.length - 1)}.${safe(sub.language)}.srt`, bytes: Buffer.from(sub.text) });
    });
  }
  return out;
}

function readManifest(path: string): ExportManifest {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!raw || typeof raw !== "object" || (raw as ExportManifest).version !== 1 || !Array.isArray((raw as ExportManifest).files) || !(raw as ExportManifest).files.every((file) => typeof file === "string")) throw new Error("YouTube export manifest is invalid.");
  return raw as ExportManifest;
}

/** Writes only within the named folder; refuses symlink roots/parents and records ownership for cleanup. */
export function writeYouTubeExport(folder: string, channels: YouTubeExportChannel[]): string[] {
  if (!folder.trim()) return [];
  const root = resolve(folder);
  if (!existsSync(root) || lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) throw new Error("Export folder must be an existing directory, not a symlink.");
  const realRoot = realpathSync(root);
  const prior = join(realRoot, ".maipai-youtube-manifest.json");
  let previous: string[] = [];
  let stamps: Record<string, string> = {};
  const nextStamps: Record<string, string> = {};
  if (existsSync(prior)) {
    if (lstatSync(prior).isSymbolicLink() || !lstatSync(prior).isFile()) throw new Error("YouTube export manifest is unsafe.");
    const manifest = readManifest(prior);
    previous = manifest.files;
    stamps = manifest.sources ?? {};
    for (const rel of previous) safeManifestPath(realRoot, rel);
  }
  const plan = youtubeExportPlan(channels);
  const wanted = new Set(plan.map((entry) => entry.path));
  const written: string[] = [];
  for (const entry of plan) {
    const target = resolve(realRoot, entry.path);
    if (!inside(realRoot, target)) throw new Error("Export path escapes the named folder.");
    let cursor = realRoot;
    for (const part of relative(realRoot, dirname(target)).split(sep).filter(Boolean)) { cursor = join(cursor, part); if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) throw new Error("Export path crosses a symlink."); }
    makeDir(dirname(target), { recursive: true });
    if (existsSync(target)) {
      if (lstatSync(target).isSymbolicLink()) throw new Error("Export target is a symlink.");
      if (!previous.includes(entry.path)) throw new Error("Refusing to overwrite a file the exporter does not own.");
    }
    let stamp: string | null = null;
    if (entry.sourcePath) {
      if (!existsSync(entry.sourcePath) || lstatSync(entry.sourcePath).isSymbolicLink() || !lstatSync(entry.sourcePath).isFile()) throw new Error("Export source file is unsafe.");
      const source = lstatSync(entry.sourcePath);
      stamp = `${source.size}:${source.mtimeMs}`;
      nextStamps[entry.path] = stamp;
    }
    // The export runs every minute: a file that would come out the same is left as it is.
    if (existsSync(target) && (entry.sourcePath
      ? stamps[entry.path] === stamp && lstatSync(target).size === lstatSync(entry.sourcePath).size
      : readFileSync(target).equals(entry.bytes ?? new Uint8Array()))) { written.push(entry.path); continue; }
    const temp = `${target}.maipai-tmp`;
    if (existsSync(temp)) throw new Error("Export temporary path already exists.");
    if (entry.sourcePath) copyFileSync(entry.sourcePath, temp, 0);
    else writeFileSync(temp, entry.bytes ?? new Uint8Array(), { flag: "wx", mode: 0o600 });
    renameSync(temp, target);
    written.push(entry.path);
  }
  for (const rel of previous) if (!wanted.has(rel)) {
    const target = safeManifestPath(realRoot, rel);
    if (!crossesSymlink(realRoot, target) && existsSync(target) && lstatSync(target).isFile()) rmSync(target);
  }
  const manifest = JSON.stringify({ version: 1, files: written, sources: nextStamps } satisfies ExportManifest, null, 2);
  if (!existsSync(prior) || readFileSync(prior, "utf8") !== manifest) {
    const next = `${prior}.tmp`;
    writeFileSync(next, manifest, { flag: "wx", mode: 0o600 });
    renameSync(next, prior);
  }
  return written;
}

export function cleanupYouTubeExport(folder: string): string[] {
  if (!folder.trim()) return [];
  const root = resolve(folder);
  if (!existsSync(root) || lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) return [];
  const realRoot = realpathSync(root);
  const manifestPath = join(realRoot, ".maipai-youtube-manifest.json");
  if (!existsSync(manifestPath)) return [];
  if (lstatSync(manifestPath).isSymbolicLink() || !lstatSync(manifestPath).isFile()) throw new Error("YouTube export manifest is unsafe.");
  const manifest = readManifest(manifestPath);
  const removed: string[] = [];
  for (const rel of manifest.files) {
    const target = safeManifestPath(realRoot, rel);
    if (crossesSymlink(realRoot, target)) continue;
    if (existsSync(target) && lstatSync(target).isFile()) { rmSync(target); removed.push(rel); }
  }
  rmSync(manifestPath);
  return removed;
}

export async function runYouTubeExport(actor: PersonRow): Promise<{ exported: number; files: number }> {
  if (!isOwnerOrAdmin(actor)) throw Object.assign(new Error("Forbidden"), { status: 403 });
  const folder = String(getHouseholdSettingValue("youtube.export.folder") ?? "").trim();
  if (!folder) return { exported: 0, files: 0 };
  const keepLatest = getHouseholdSettingValue("youtube.export.keep_latest");
  const removeWatched = getHouseholdSettingValue("youtube.export.remove_watched") === true;
  const sources = db.select().from(mediaSources).where(and(eq(mediaSources.kind, "channel"), isNull(mediaSources.deletedAt))).all();
  const peopleRows = db.select().from(people).all() as PersonRow[];
  const viewerChannels = new Map<string, YouTubeExportChannel>();
  let exported = 0;
  for (const sourceRow of sources) {
    const owner = peopleRows.find((person) => person.id === sourceRow.ownerPersonId && !person.deletedAt);
    if (!owner) continue;
    let channelName = sourceRow.label || "YouTube";
    let videos: YouTubeExportVideo[] = [];
    const rows = db.select().from(mediaItems).where(and(eq(mediaItems.sourceId, sourceRow.id), isNull(mediaItems.deletedAt))).all();
    const readable: Array<{ item: ReturnType<typeof itemFromRow>; path: string; row: typeof rows[number] }> = [];
    for (const row of rows) {
      let item: ReturnType<typeof itemFromRow>;
      try { item = itemFromRow(row); } catch { continue; }
      const external = item.external as ({ extractor?: string; id?: string; channel_name?: string; channel_id?: string; published_at?: string | null } | null);
      if (item.kind !== "video" || external?.extractor !== "youtube" || !external.id || !row.locFileId) continue;
      const gated = readableItem(owner, item.id);
      if (!gated) continue;
      const attachment = db.select().from(attachments).where(eq(attachments.id, row.locFileId)).get();
      if (!attachment || attachment.origin !== "fetched") continue;
      let path: string;
      try { path = attachmentFilePath(attachment.storagePath); } catch { continue; }
      if (!existsSync(path) || lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) continue;
      readable.push({ item: gated, path, row });
      channelName = external.channel_name || channelName;
    }
    const allowed = new Set(filterWebVideos({ person: owner } as WebViewer, readable.map(({ item }) => {
      const ext = item.external as ({ id?: string; channel_id?: string; channel_name?: string } | null);
      return { videoId: ext?.id ?? "", channelId: ext?.channel_id ?? null, title: item.title, channelTitle: ext?.channel_name ?? null, rating: getStamp("media_item", item.id) };
    })).map((item) => item.videoId));
    for (const candidate of readable) {
      const ext = candidate.item.external as ({ id?: string; published_at?: string | null } | null);
      if (!ext?.id || !allowed.has(ext.id) || (removeWatched && getProgress(owner.id, candidate.item.id)?.completed)) continue;
      const mediaType = candidate.row.mediaType.toLowerCase();
      const extension = extname(candidate.path).slice(1) || (mediaType.includes("webm") ? "webm" : mediaType.includes("quicktime") ? "mov" : "mp4");
      videos.push({ id: ext.id, title: candidate.item.title, publishedAt: ext.published_at ?? null, extension, sourcePath: candidate.path });
    }
    videos.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
    const n = typeof keepLatest === "number" && Number.isInteger(keepLatest) && keepLatest > 0 ? keepLatest : null;
    if (n) videos = videos.slice(0, n);
    if (videos.length) { viewerChannels.set(`${owner.id}:${sourceRow.id}`, { name: channelName, videos }); exported += videos.length; }
  }
  return { exported, files: writeYouTubeExport(folder, [...viewerChannels.values()]).length };
}
