// The Videos home banner takes slides from every source the person may see: videos made at home, the hub's library, then YouTube.
// Each source keeps its own gates; another source joins by adding its rows to the list below. A video with no artwork keeps its slide (the kit draws a placeholder).
import { inFeed } from "./sources";
import { mediaAppData } from "@/lib/media/appHost";
import { youtubeBrowseRows } from "@/lib/media/youtubeBrowse";
import type { PersonRow } from "@/types";

const SLIDES = 6;
type Row = Record<string, unknown>;
export type Slide = { id: string; title: string; eyebrow: string; meta: string; thumbnail: string; page: string; media_id: string };

const slide = (row: Row, page: string): Slide | null => {
  const text = (key: string) => (typeof row[key] === "string" ? (row[key] as string) : "");
  const id = text("id");
  const thumbnail = text("backdrop") || text("thumbnail");
  if (!id) return null;
  return { id, title: text("title").replace(/\.(mp4|mov|mkv|webm|m4v|avi)$/i, ""), eyebrow: text("channel") || text("author"), meta: text("summary") || text("meta"), thumbnail, page: text("page") || page, media_id: text("media_id") || id };
};

const hubRows = (person: PersonRow, dataId: string): Row[] => {
  const rows = mediaAppData(person, "video", dataId, { feed: "home" });
  return Array.isArray(rows) ? (rows as unknown as Row[]) : [];
};

export async function videoBillboard(person: PersonRow, deviceId?: string): Promise<Slide[]> {
  const youtube = inFeed(person, "youtube") ? (await youtubeBrowseRows(person, { scope: "youtube-billboard" }, deviceId)) as Row[] : [];
  const sources = [
    hubRows(person, "made-at-home").slice(0, 2).map((row) => slide(row, "watch")),
    hubRows(person, "featured").map((row) => slide(row, "watch")),
    youtube.map((row) => slide(row, "youtube-watch")),
  ].map((rows) => rows.filter((row): row is Slide => row !== null));
  const out: Slide[] = [];
  for (let i = 0; out.length < SLIDES && sources.some((rows) => i < rows.length); i++) {
    for (const rows of sources) {
      const next = rows[i];
      if (next && out.length < SLIDES && !out.some((seen) => seen.id === next.id)) out.push(next);
    }
  }
  return out;
}
