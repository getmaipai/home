// Any library item (music, podcast, film, show, file) as an insight source, and line-for-line cue translation.
// A person who may not see the item, or an item with no transcript, gives no source.
import type { PersonRow } from "@/types";
import { readableItem } from "@/lib/media/access";
import { transcriptRowForItem, TranscriptError } from "@/lib/transcripts/store";
import { generated, parseJson, safe } from "./generate";
import type { InsightSource } from "./mediaInsights";

type Cue = InsightSource["cues"][number];
const BATCH = 200;

export function librarySource(person: PersonRow, itemId: string): InsightSource | null {
  const item = readableItem(person, itemId);
  if (!item) return null;
  let cues: Cue[];
  try {
    cues = (transcriptRowForItem(person, itemId)?.segments ?? []).map((s) => ({ start_s: s.start, end_s: s.end, text: s.text }));
  } catch (error) {
    if (error instanceof TranscriptError) return null;
    throw error;
  }
  if (!cues.length) return null;
  return { title: item.title, description: item.description ?? undefined, duration: item.duration_s ?? cues[cues.length - 1]!.end_s, cues };
}

/** The same cues in another language, times unchanged. Null on any mismatch or held line, never a partial track. */
export async function translateCues(person: PersonRow, cues: Cue[], language: string): Promise<Cue[] | null> {
  if (!cues.length || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(language)) return null;
  const out: Cue[] = [];
  for (let from = 0; from < cues.length; from += BATCH) {
    const batch = cues.slice(from, from + BATCH);
    const text = await generated(person, `Translate each line into the language with code ${language}. Return JSON {lines: [string]} with exactly ${batch.length} entries, in order.`, JSON.stringify(batch.map((cue) => cue.text)), 8000);
    if (!text) return null;
    let lines: unknown;
    try { lines = (parseJson(text) as { lines?: unknown }).lines; } catch { return null; }
    if (!Array.isArray(lines) || lines.length !== batch.length) return null;
    for (const [i, line] of lines.entries()) {
      if (typeof line !== "string" || !line.trim() || !safe(person, line)) return null;
      out.push({ ...batch[i]!, text: line.trim() });
    }
  }
  return out;
}
