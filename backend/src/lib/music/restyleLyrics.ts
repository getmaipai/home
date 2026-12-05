// Restyling an owned file keeps the file's own words: the Stack's cover sings what it is given, and the file's own transcript fits its own timing.
// Never invents words and never logs them (rule 6a).
import { eq, or } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { readableIn } from "@/lib/media/appHost";
import type { PersonRow } from "@/types";
import type { TimedLine } from "@/lib/media/lyricsLookup";
import { lookupLyricsFor } from "@/lib/media/lyricsAction";

export const STACK_LYRICS_MAX = 4000;
export const NO_WORDS_NOTE = "No words were found for this file, so the new version has no singer. Add the lyrics to sing them.";

/** Trim to the limit at a line boundary. */
export function trimAtLine(text: string, max = STACK_LYRICS_MAX): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = cut.lastIndexOf("\n");
  return end > 0 ? cut.slice(0, end) : cut;
}

interface StoredLyrics { text?: string; timed?: { line?: string; section?: string | null }[] }

/** Try the existing guarded Library lookup when this file has no words. */
export async function ensureStoredWords(person: PersonRow, fileId: string, deps?: { fetch?: typeof fetch; nowMs?: () => number }): Promise<void> {
  const row = db.select({ id: mediaItems.id, lyrics: mediaItems.lyrics }).from(mediaItems).where(or(eq(mediaItems.locFileId, fileId), eq(mediaItems.id, fileId))).get();
  if (!row || row.lyrics) return;
  try { await lookupLyricsFor(person, row.id, deps); } catch { /* Lookup failures leave the existing fallback in place. */ }
}

/** The words the Library already holds for this file (by file id or Library item id), with section tags, or "" when it holds none. */
export function storedLyricsFor(person: PersonRow, fileId: string): string {
  const row = db.select({ id: mediaItems.id, lyrics: mediaItems.lyrics }).from(mediaItems).where(or(eq(mediaItems.locFileId, fileId), eq(mediaItems.id, fileId))).get();
  if (!row?.lyrics || !readableIn(person, "audio", row.id)) return "";
  let stored: StoredLyrics;
  try { stored = JSON.parse(row.lyrics) as StoredLyrics; } catch { return ""; }
  const rows = (stored.timed ?? []).filter((r) => typeof r.line === "string" && r.line.trim() !== "");
  if (rows.length) {
    const out: string[] = []; let last: string | null | undefined;
    for (const r of rows) {
      const section = r.section?.trim() || null;
      if (section && section !== last) out.push(`[${section}]`);
      if (section) last = section;
      out.push(r.line!.trim());
    }
    return trimAtLine(out.join("\n"));
  }
  return trimAtLine((stored.text ?? "").trim());
}

/** Timed words already held by the readable Library item; lyric text is never logged. */
export function storedTimedLinesFor(person: PersonRow, fileId: string): TimedLine[] {
  const row = db.select({ id: mediaItems.id, lyrics: mediaItems.lyrics }).from(mediaItems).where(or(eq(mediaItems.locFileId, fileId), eq(mediaItems.id, fileId))).get();
  if (!row?.lyrics || !readableIn(person, "audio", row.id)) return [];
  try {
    const stored = JSON.parse(row.lyrics) as { timed?: { t?: number; line?: string; section?: string | null }[] };
    return (stored.timed ?? []).filter((r): r is { t: number; line: string; section?: string | null } => Number.isFinite(r.t) && typeof r.line === "string" && !!r.line.trim())
      .map((r) => ({ t: r.t, line: r.line.trim(), ...(r.section ? { section: r.section } : {}) }));
  } catch { return []; }
}
