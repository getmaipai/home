// MEDIA-SCALE-01: the two techniques every long list of media uses, for episodes, songs, videos and books alike. Written once here so no
// screen invents its own.
//
//  1. Search by words: one full-text index (`media_items_fts`, migration 0220) answers "which items contain these words", best title match first.
//     The words are folded (case, accents, punctuation) and every word matches from its start as typed. The caller's own gated item query
//     decides what the person may see: this module never returns an item, only ranks ids the caller then reads through `queryItems`.
//  2. Pages by position, never by count: a page is "the next N after this item" (a keyset: the item's date and id), so page 40 costs what page 1
//     costs, rows added while scrolling never repeat or skip, and the database walks an index instead of sorting everything.
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import type { PersonRow } from "@/types";
import { queryItems, type MediaAppId } from "./appHost";
import type { MediaItem } from "./model";

const MAX_WORDS = 8;
const FOLD = /[̀-ͯ]/g;

/** The typed words as plain lower-case tokens: letters and digits only, accents removed. */
export function wordsOf(text: string): string[] {
  return text.normalize("NFD").replace(FOLD, "").toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, MAX_WORDS);
}

/** An FTS5 query for the words: each one quoted (so no typed character is ever syntax) and open-ended, all required. Null when there is nothing to ask. */
export function ftsQueryFor(text: string): string | null {
  const tokens = wordsOf(text);
  return tokens.length === 0 ? null : tokens.map((token) => `"${token}"*`).join(" ");
}

/** Ids of items holding every typed word, best match first (title words weigh most, then show/artist, then notes), up to `limit`. Rows are not gated here. */
export function searchItemIds(text: string, opts: { kinds?: readonly string[]; limit?: number } = {}): string[] {
  const query = ftsQueryFor(text);
  if (!query) return [];
  const limit = Math.max(1, Math.min(opts.limit ?? 200, 2000));
  const kindFilter = opts.kinds?.length ? sql` AND m.kind IN (${sql.join(opts.kinds.map((kind) => sql`${kind}`), sql`, `)})` : sql``;
  const rows = db.all<{ id: string }>(sql`SELECT m.id AS id FROM media_items_fts f JOIN media_items m ON m.rowid = f.rowid WHERE media_items_fts MATCH ${query}${kindFilter} ORDER BY bm25(media_items_fts, 10.0, 3.0, 3.0, 2.0, 1.0), m.published_at DESC LIMIT ${limit}`);
  return rows.map((row) => row.id);
}

export type PageSort = "newest" | "oldest";
export interface ItemPage { items: MediaItem[]; /** The cursor for the next page, or null at the end. */ next: string | null }

const encode = (publishedAt: string | null, id: string): string => Buffer.from(JSON.stringify([publishedAt ?? "", id])).toString("base64url");
export function decodeCursor(cursor: string | null | undefined): { publishedAt: string; id: string } | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    return Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string" ? { publishedAt: parsed[0], id: parsed[1] } : null;
  } catch { return null; }
}

/** One page of the person's items in a date order, starting after `after`. `where` narrows the set (a show, an album); gates are `queryItems`' own.
 * Reads one more than the page to know whether another exists, and keeps reading when the gates hid rows, so a page is full unless the list ends. */
export function pageItems(person: PersonRow, appId: MediaAppId, opts: { where?: SQL; sort?: PageSort; after?: string | null; limit?: number; followedOnly?: boolean } = {}): ItemPage {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  const sort = opts.sort ?? "newest";
  const dir = sort === "newest" ? desc : asc;
  const items: MediaItem[] = [];
  let after = decodeCursor(opts.after);
  for (let round = 0; round < 20 && items.length < limit + 1; round++) {
    const keyset = after ? (sort === "newest" ? sql`(${mediaItems.publishedAt}, ${mediaItems.id}) < (${after.publishedAt}, ${after.id})` : sql`(${mediaItems.publishedAt}, ${mediaItems.id}) > (${after.publishedAt}, ${after.id})`) : undefined;
    const where = opts.where && keyset ? and(opts.where, keyset) : opts.where ?? keyset;
    const report: { exhausted: boolean; last?: { id: string; publishedAt: string | null } } = { exhausted: false };
    items.push(...queryItems(person, appId, { ...(where ? { where } : {}), order: [dir(mediaItems.publishedAt), dir(mediaItems.id)], limit: limit + 1 - items.length, ...(opts.followedOnly ? { followedOnly: true } : {}), report }));
    // The gates may have hidden some of what was read: carry on from the last row the database gave, not the last one shown.
    if (report.exhausted || !report.last) break;
    after = { publishedAt: report.last.publishedAt ?? "", id: report.last.id };
  }
  const more = items.length > limit;
  const page = items.slice(0, limit);
  const lastShown = page[page.length - 1];
  return { items: page, next: more && lastShown ? encode(publishedOf(lastShown), lastShown.id) : null };
}

/** The date an item pages by: its publish date when it has one, else when it was added (what the database column computes). */
export const publishedOf = (item: MediaItem): string | null => (item.external as { published_at?: string | null } | null)?.published_at ?? item.added_at ?? null;

/** An item's own position in a date order: what a list row carries so the next page can start after it. */
export const cursorOf = (item: MediaItem): string => encode(publishedOf(item), item.id);
