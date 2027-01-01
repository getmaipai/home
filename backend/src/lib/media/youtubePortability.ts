import { parse as parseCsv } from "csv-parse/sync";
import { parseOpml } from "feedsmith";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaSources } from "@/db/schema";
import type { PersonRow } from "@/types";
import { managesFollows, createFollow, listFollows } from "./youtubeSaved";

const MAX_BYTES = 1_000_000;
const MAX_ROWS = 2000;
const VIDEO_FEED = /^https:\/\/www\.youtube\.com\/feeds\/videos\.xml\?channel_id=(UC[A-Za-z0-9_-]{22})$/;

export type ImportFormat = "csv" | "opml";
type Channel = { id: string; url: string; title: string };
export type ImportResult = { ok: true; imported: number; skipped: number } | { ok: false; status: 400 | 403; error: string };

function parseCsvChannels(text: string): Channel[] {
  const rows = parseCsv(text, { bom: true, columns: true, skip_empty_lines: true, relax_column_count: false, max_record_size: MAX_BYTES }) as Record<string, string>[];
  if (rows.length > MAX_ROWS) throw new Error("The import has more than 2000 channels. Split it into smaller files and try again.");
  return rows.map((row) => {
    const id = String(row["Channel Id"] ?? "").trim();
    const url = String(row["Channel Url"] ?? "").trim();
    const title = String(row["Channel Title"] ?? "").trim();
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(id) || !title || !url) throw new Error("The CSV needs Channel Id, Channel Url, and Channel Title for every row.");
    return { id, url: `https://www.youtube.com/channel/${id}`, title };
  });
}

function parseOpmlChannels(text: string): Channel[] {
  type Outline = { xmlUrl?: string; title?: string; text?: string; outlines?: Outline[] };
  const parsed = parseOpml(text) as { body?: { outlines?: Outline[] } };
  const out: Channel[] = [];
  const visit = (nodes: Outline[] | undefined) => {
    for (const node of nodes ?? []) {
      if (node.xmlUrl) {
        const id = VIDEO_FEED.exec(node.xmlUrl)?.[1];
        if (!id) continue;
        out.push({ id, url: `https://www.youtube.com/channel/${id}`, title: String(node.title ?? node.text ?? id) });
      }
      visit(node.outlines);
      if (out.length > MAX_ROWS) throw new Error("The import has more than 2000 channels. Split it into smaller files and try again.");
    }
  };
  visit(parsed.body?.outlines);
  return out;
}

export function importFollows(actor: PersonRow, format: ImportFormat, text: string): ImportResult {
  if (!managesFollows(actor)) return { ok: false, status: 403, error: "An adult can import followed channels." };
  if (new TextEncoder().encode(text).byteLength > MAX_BYTES) return { ok: false, status: 400, error: "The import is too large. Keep it under 1 MB and try again." };
  try {
    const channels = format === "csv" ? parseCsvChannels(text) : parseOpmlChannels(text);
    if (channels.length > MAX_ROWS) return { ok: false, status: 400, error: "The import has more than 2000 channels. Split it into smaller files and try again." };
    const existing = new Set(listFollows(actor).filter((entry) => entry.row.kind === "channel").map((entry) => entry.row.url));
    let imported = 0;
    let skipped = 0;
    const base = Date.now();
    // Each channel is checked once a day at most, and no more than one every five minutes, inside the Stack's daily caps.
    const pollMinutes = Math.max(24 * 60, channels.length * 5);
    for (const channel of channels) {
      if (existing.has(channel.url)) { skipped++; continue; }
      const result = createFollow(actor, { url: channel.url, kind: "channel", label: channel.title, auto: { save: "none" } });
      if (!result.ok) { skipped++; continue; }
      existing.add(channel.url);
      // Due is lastCheckedAt plus pollMinutes, so this places the first checks five minutes apart.
      const dueAt = new Date(base + (imported + 1) * 5 * 60_000 - pollMinutes * 60_000).toISOString();
      db.update(mediaSources).set({ lastCheckedAt: dueAt, pollMinutes }).where(eq(mediaSources.id, result.source.id)).run();
      imported++;
    }
    return { ok: true, imported, skipped };
  } catch (error) {
    return { ok: false, status: 400, error: error instanceof Error ? error.message : "The file could not be read. Check its format and try again." };
  }
}

export function exportFollows(actor: PersonRow, format: "opml" | "feeds"): string | null {
  if (!managesFollows(actor)) return null;
  const urls = [...new Set(listFollows(actor).filter(({ row }) => row.kind === "channel").map(({ row }) => row.url).filter((url): url is string => !!url))];
  const feeds = urls.map((url) => {
    const id = /\/channel\/(UC[A-Za-z0-9_-]{22})$/.exec(url)?.[1];
    return id ? `https://www.youtube.com/feeds/videos.xml?channel_id=${id}` : null;
  }).filter((url): url is string => !!url);
  if (format === "feeds") return feeds.join("\n") + (feeds.length ? "\n" : "");
  const outlines = feeds.map((feed) => `    <outline type="rss" text="${feed}" title="${feed}" xmlUrl="${feed}"/>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0"><head><title>MaiPai YouTube follows</title></head><body>\n${outlines}\n</body></opml>\n`;
}
