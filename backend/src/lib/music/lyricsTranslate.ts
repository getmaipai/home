import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { musicLyricTranslations } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { translateItems, type Completer } from "@/lib/translate/core";
import { hubCompleter } from "@/lib/translate/engine";
import type { PersonRow } from "@/types";
import { trips } from "@/lib/media/band";
import { getPersonSettingValue } from "@/lib/settings";

export const sourceHash = (lines: string[]) => createHash("sha256").update(lines.join("\n")).digest("hex");

export async function translateLines(lines: string[], language: string, translate: (language: string, batch: string[]) => Promise<string[]>): Promise<(string | null)[]> {
  const completer: Completer = async (messages) => {
    try {
      const batch: unknown = JSON.parse(messages[1]?.content ?? "");
      if (!Array.isArray(batch) || !batch.every((line) => typeof line === "string")) return { ok: false };
      const result = await translate(language, batch as string[]);
      return { ok: true, text: JSON.stringify(result) };
    } catch { return { ok: false }; }
  };
  return (await translateItems({ items: lines, from: "the original language", to: language, kind: "lyric", completer })).results;
}

export function cachedTranslation(mediaId: string, language: string, lines: string[]): (string | null)[] | null {
  const hash = sourceHash(lines);
  const row = db.select().from(musicLyricTranslations).where(and(eq(musicLyricTranslations.mediaId, mediaId), eq(musicLyricTranslations.language, language))).get();
  if (!row) return null;
  if (row.sourceHash !== hash) {
    db.delete(musicLyricTranslations).where(eq(musicLyricTranslations.id, row.id)).run();
    return null;
  }
  try { const parsed = JSON.parse(row.linesJson); return Array.isArray(parsed) && parsed.length === lines.length ? parsed : null; } catch { return null; }
}

export async function fillTranslation(mediaId: string, language: string, lines: string[], keep?: string[]): Promise<void> {
  const started = Date.now();
  const hash = sourceHash(lines);
  const result = await translateItems({ items: lines, from: "the original language", to: language, kind: "lyric", completer: hubCompleter(), keep });
  const translated = result.results;
  // The band check stays the ingest-time trips() check.
  // A translation that trips the same text check lyrics pass at ingest is dropped, never stored (rule 0: the band outranks the toggle).
  if (translated.some((line) => line === null || trips(line))) return;
  const existing = db.select({ id: musicLyricTranslations.id }).from(musicLyricTranslations).where(and(eq(musicLyricTranslations.mediaId, mediaId), eq(musicLyricTranslations.language, language))).get();
  if (existing) db.update(musicLyricTranslations).set({ sourceHash: hash, linesJson: JSON.stringify(translated), createdAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(musicLyricTranslations.id, existing.id)).run();
  else db.insert(musicLyricTranslations).values({ id: randomUUID(), mediaId, language, sourceHash: hash, linesJson: JSON.stringify(translated), createdAt: new Date().toISOString(), hlc: nextHlc() }).run();
  console.info(`[music-lyrics-translation] lines=${lines.length} ms=${Date.now() - started}`);
}

// MUSIC-GEN-20c-e: a pronunciation line (the lyric written in Latin letters, as sung) under a translated line, for lines in another script.
// It is stored as its own cache row (language "pronunciation") because it belongs to the song, not to the reader's language.
const PRONUNCIATION_KEY = "pronunciation";
export interface PronouncedLyric { secondary?: string; pronunciation?: string }

/** Indexes of lines with a letter outside the Latin script (Japanese, Cyrillic, Arabic and so on); Latin-script lines need no reading help. */
export function linesNeedingPronunciation(lines: string[]): number[] {
  return lines.flatMap((line, index) => /\p{L}/u.test(line.replace(/\p{Script=Latin}/gu, "")) ? [index] : []);
}

export function cachedPronunciation(mediaId: string, lines: string[]): (string | null)[] | null {
  return cachedTranslation(mediaId, PRONUNCIATION_KEY, lines);
}

export async function fillPronunciation(mediaId: string, lines: string[]): Promise<void> {
  const at = linesNeedingPronunciation(lines);
  if (!at.length) return;
  const wanted = at.map((index) => lines[index]!);
  const completer = hubCompleter();
  const system = `Write each lyric line in Latin letters as it is sung (romanization), so someone who cannot read the script can sing along. Return only a JSON array of exactly ${wanted.length} strings, in the same order. No translation.`;
  const response = await completer([{ role: "system", content: system }, { role: "user", content: JSON.stringify(wanted) }]);
  if (!response.ok) return;
  let parsed: unknown;
  try { parsed = JSON.parse(response.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); } catch { return; }
  if (!Array.isArray(parsed) || parsed.length !== wanted.length || !parsed.every((item) => typeof item === "string" && item.trim())) return;
  if ((parsed as string[]).some((line) => trips(line))) return;
  const full: (string | null)[] = lines.map(() => null);
  at.forEach((index, i) => { full[index] = (parsed as string[])[i]!.trim(); });
  const hash = sourceHash(lines);
  const key = and(eq(musicLyricTranslations.mediaId, mediaId), eq(musicLyricTranslations.language, PRONUNCIATION_KEY));
  const existing = db.select({ id: musicLyricTranslations.id }).from(musicLyricTranslations).where(key).get();
  if (existing) db.update(musicLyricTranslations).set({ sourceHash: hash, linesJson: JSON.stringify(full), createdAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(musicLyricTranslations.id, existing.id)).run();
  else db.insert(musicLyricTranslations).values({ id: randomUUID(), mediaId, language: PRONUNCIATION_KEY, sourceHash: hash, linesJson: JSON.stringify(full), createdAt: new Date().toISOString(), hlc: nextHlc() }).run();
  console.info(`[music-lyrics-pronunciation] lines=${at.length}`);
}

/** The card's lines with each translation as `secondary`, and where a pronunciation exists it sits above the translation in the same line. No translation, no extra line. */
export function withTranslation<T extends { line: string }>(timed: T[], translated: (string | null)[] | null, pronunciation: (string | null)[] | null): Array<T & PronouncedLyric> {
  return timed.map((line, index) => {
    const translation = translated?.[index];
    if (!translation) return line;
    const reading = pronunciation?.[index] ?? undefined;
    return { ...line, secondary: reading ? `${reading}\n${translation}` : translation, ...(reading ? { pronunciation: reading } : {}) };
  });
}

export function translationLanguage(person: PersonRow): string {
  const value = getPersonSettingValue(person, "music.lyrics_translate");
  return typeof value === "string" ? value.trim() : "";
}

export function cachedMadeTranslation(mediaId: string, language: string, lines: string[]): (string | null)[] | null {
  return cachedTranslation(`made:${mediaId}`, language, lines);
}

export function cachedMadePronunciation(mediaId: string, lines: string[]): (string | null)[] | null {
  return cachedPronunciation(`made:${mediaId}`, lines);
}

export async function fillMadePronunciation(mediaId: string, lines: string[]): Promise<void> {
  return fillPronunciation(`made:${mediaId}`, lines);
}

export async function fillMadeTranslation(mediaId: string, language: string, lines: string[], keep?: string[]): Promise<void> {
  return fillTranslation(`made:${mediaId}`, language, lines, keep);
}
