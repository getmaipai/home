// Restyling an owned file keeps the file's own words: the Stack's cover sings what it is given, and the file's own transcript fits its own timing.
// Never invents words and never logs them (rule 6a).
import { eq, or } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { readableIn } from "@/lib/media/appHost";
import type { PersonRow } from "@/types";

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
