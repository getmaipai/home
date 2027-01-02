import { beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app } from "@/app";
import { db } from "@/db";
import { mediaItems, mediaSources, people } from "@/db/schema";
import { createFetchedFileFromPath } from "@/lib/media/fetchedFiles";
import { readableItem } from "@/lib/media/access";
import { itemToRow, MediaItem, sourceFromRow } from "@/lib/media/model";
import { sourceVisibleTo } from "@/lib/media/access";
import { putStamp } from "@/lib/filter/stamps";
import { cleanupYouTubeExport, runYouTubeExport, writeYouTubeExport, youtubeExportPlan } from "@/lib/media/youtubeExport";
import { filterWebVideos } from "@/lib/media/webWatch";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { ContentRating } from "@maipai/spec/ratings/ts/contentRating";

beforeEach(() => resetDb());
const channel = { name: "A & B", videos: [{ id: "fixturevid01", title: "A < B", publishedAt: "2026-01-05", extension: "mp4", sourcePath: "/tmp/unused-fixture", thumbnail: new Uint8Array([3]), subtitles: [{ language: "en", text: "1\n00:00:00,000 --> 00:00:01,000\nHi" }] }] };

test("plans exact TV season filename and escaped nfo fixtures", () => {
  const plan = youtubeExportPlan([channel]);
  expect(plan.map((entry) => entry.path)).toEqual([
    "A & B/tvshow.nfo",
    "A & B/Season 2026/A & B - S2026E010501 - A _ B [fixturevid01].mp4",
    "A & B/Season 2026/A & B - S2026E010501 - A _ B [fixturevid01].nfo",
    "A & B/Season 2026/A & B - S2026E010501 - A _ B [fixturevid01]-thumb.jpg",
    "A & B/Season 2026/A & B - S2026E010501 - A _ B [fixturevid01].en.srt",
  ]);
  expect(Buffer.from(plan[0]!.bytes!).toString()).toBe('<?xml version="1.0" encoding="UTF-8"?>\n<tvshow><title>A &amp; B</title></tvshow>');
  expect(Buffer.from(plan[2]!.bytes!).toString()).toBe('<?xml version="1.0" encoding="UTF-8"?>\n<episodedetails><title>A &lt; B</title><showtitle>A &amp; B</showtitle><season>2026</season><episode>10501</episode><uniqueid>fixturevid01</uniqueid><aired>2026-01-05</aired></episodedetails>');
});

test("two followers of one channel are one show with each video once", () => {
  const paths = youtubeExportPlan([channel, channel]).map((entry) => entry.path);
  expect(new Set(paths).size).toBe(paths.length);
  expect(paths.filter((path) => path.endsWith(".mp4"))).toHaveLength(1);
});

test("manifest cleanup preserves foreign files and removes only previously listed files", () => {
  const root = mkdtempSync(join(tmpdir(), "yt-export-"));
  try {
    const video = join(root, "source.mp4"); writeFileSync(video, "fixture video bytes");
    const folder = join(root, "library"); mkdirSync(folder);
    writeFileSync(join(folder, "foreign.mkv"), "keep me");
    writeYouTubeExport(folder, [{ ...channel, videos: [{ ...channel.videos[0]!, sourcePath: video, thumbnail: null, subtitles: [] }] }]);
    const removed = cleanupYouTubeExport(folder);
    expect(removed).toContain("A & B/tvshow.nfo");
    expect(readFileSync(join(folder, "foreign.mkv"), "utf8")).toBe("keep me");
    expect(existsSync(join(folder, "A & B"))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("manifest rejects traversal and absolute entries; destination and parent symlinks are never followed", () => {
  const root = mkdtempSync(join(tmpdir(), "yt-export-safe-"));
  try {
    const folder = join(root, "library"); mkdirSync(folder);
    const manifest = join(folder, ".maipai-youtube-manifest.json");
    writeFileSync(manifest, JSON.stringify({ version: 1, files: ["../outside"] }));
    expect(() => cleanupYouTubeExport(folder)).toThrow();
    writeFileSync(manifest, JSON.stringify({ version: 1, files: [join(root, "outside")] }));
    expect(() => cleanupYouTubeExport(folder)).toThrow();
    const outside = join(root, "outside"); mkdirSync(outside); writeFileSync(join(outside, "marker"), "safe");
    rmSync(manifest);
    symlinkSync(outside, join(folder, "A & B"));
    expect(() => writeYouTubeExport(folder, [channel])).toThrow();
    expect(readFileSync(join(outside, "marker"), "utf8")).toBe("safe");
    rmSync(join(folder, "A & B")); symlinkSync(outside, join(root, "root-link"));
    expect(() => writeYouTubeExport(join(root, "root-link"), [channel])).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

async function household() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const add = async (name: string, role: string) => {
    const { id } = await (await owner.post("/api/people", { displayName: name, role, secret: "0000" })).json() as { id: string };
    const client = new TestClient(); await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    return { id, client, row: db.select().from(people).all().find((person) => person.id === id)! };
  };
  const child = await add("Pippa", "child");
  return { owner, child };
}

test("child-owned follow exports only approved videos; non-admin route is refused", async () => {
  const { owner, child } = await household();
  const folder = mkdtempSync(join(tmpdir(), "yt-export-gate-"));
  try {
    await owner.put("/api/settings", { scope: "household", key: "youtube.export.folder", value: folder });
    const sourceId = "msrc-exportchild01";
    db.insert(mediaSources).values({ id: sourceId, kind: "channel", scope: "person", ownerPersonId: child.id, visibleTo: JSON.stringify([child.id]), label: "Fixture show", url: "https://www.youtube.com/channel/UCapproved000000000000aa", rootPath: null, createdAt: new Date().toISOString(), hlc: "1:0:aaaaaa", provenance: `person:${child.id}` }).run();
    const addItem = async (id: string, title: string, rating: "G" | "R") => {
      const now = new Date().toISOString();
      const sourcePath = join(folder, `${id}.mp4`); writeFileSync(sourcePath, `hand-written ${id}`);
      const saved = await createFetchedFileFromPath(child.row, { mediaType: "video/mp4", mediaSourceId: sourceId, note: "youtube:saved" }, sourcePath);
      if (!saved.ok) throw new Error(saved.error);
      const item = MediaItem.parse({ id: `media-${id}`, kind: "video", title, subtitle: "Fixture show", source_id: sourceId, location: { file_id: saved.value.id }, playable: "original", media_type: "video/mp4", external: { extractor: "youtube", id, url: `https://www.youtube.com/watch?v=${id}`, channel_id: "UCapproved000000000000aa", channel_name: "Fixture show", published_at: "2026-12-01T00:00:00.000Z" }, advisory: { explicit: false, source: "platform" }, band_ok: "child", created_at: now, added_at: now, hlc: "1:0:aaaaaa", provenance: `person:${child.id}` });
      db.insert(mediaItems).values(itemToRow(item)).run();
      putStamp({ kind: "media_item", id: `media-${id}` }, ContentRating.parse({ level: rating, source: "given", rater: "fixture", rater_version: 1, rated_at: now }), "fixture");
    };
    await addItem("aaaaaaaaaaa", "Approved garden video", "G");
    await addItem("bbbbbbbbbbb", "Over ceiling video", "R");
    expect(sourceVisibleTo(sourceFromRow(db.select().from(mediaSources).get()!), child.row)).toBe(true);
    expect(readableItem(child.row, "media-aaaaaaaaaaa")?.title).toBe("Approved garden video");
    expect(filterWebVideos({ person: null }, [{ videoId: "approved0001", channelId: "UCapproved000000000000aa", title: "ok" }])).toEqual([]);
    const result = await runYouTubeExport(db.select().from(people).all().find((person) => person.role === "owner")!);
    expect(result.exported).toBe(1);
    expect(readFileSync(join(folder, "Fixture show", "Season 2026", "Fixture show - S2026E120101 - Approved garden video [aaaaaaaaaaa].mp4"), "utf8")).toBe("hand-written aaaaaaaaaaa");
    expect((await child.client.post("/api/youtube/export")).status).toBe(403);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test("the package export row is owner-only and its action reports the exported count", async () => {
  const { owner, child } = await household();
  const folder = mkdtempSync(join(tmpdir(), "yt-export-action-"));
  try {
    await owner.put("/api/settings", { scope: "household", key: "youtube.export.folder", value: folder });
    const ownerRows = await owner.post("/api/plugins/video/data/channels", { scope: "youtube-admin-actions" });
    const childRows = await child.client.post("/api/plugins/video/data/channels", { scope: "youtube-admin-actions" });
    expect(await ownerRows.json()).toEqual([{ id: "youtube-export", label: "Export saved videos to media server" }]);
    expect(await childRows.json()).toEqual([]);
    const result = await owner.post("/api/plugins/video/actions/export-media", {});
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ exported: 0, message: "0 videos exported to the media server." });
    expect((await child.client.post("/api/plugins/video/actions/export-media", {})).status).toBe(403);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
