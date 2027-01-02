// VIDEO-SOURCES-01: the one list of places the Video feed can draw from, the household's switch for each and each person's own
// include or exclude. Nothing here reaches a service: an outside source with no adapter is "locked" and cannot be turned on
// (RULES.md V1). The choice only removes rows from lists that are already gated per viewer; it never adds one.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources, settingsValues } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

const FAMILY_OFF_KEY = "video.family_left_out";
const EXCLUDED_KEY = "video.sources_excluded";
/** The household's own videos as one creator. A channel name cannot collide with it. */
export const FAMILY_CREATOR = "maipai:family";

export interface VideoSource { id: string; name: string; /** False is locked off: no adapter exists and nothing can turn it on. */ switchable: boolean }

export const VIDEO_SOURCES: readonly VideoSource[] = [
  { id: "family", name: "Family", switchable: true },
  { id: "youtube", name: "YouTube", switchable: true },
  { id: "peertube", name: "PeerTube", switchable: false },
  { id: "nasa", name: "NASA", switchable: false },
  { id: "internet-archive", name: "Internet Archive", switchable: false },
  { id: "vimeo", name: "Vimeo", switchable: false },
  { id: "dailymotion", name: "Dailymotion", switchable: false },
  { id: "twitch", name: "Twitch", switchable: false },
  { id: "tiktok", name: "TikTok", switchable: false },
  { id: "podcasts", name: "Video podcasts", switchable: false },
];

export const videoSource = (id: string): VideoSource | undefined => VIDEO_SOURCES.find((source) => source.id === id);

/** YouTube keeps its own registered switch. Family's is on unless an owner or admin left it out. */
export function sourceOn(id: string): boolean {
  if (id === "youtube") return getHouseholdSettingValue("youtube.enabled") === true;
  if (id !== "family") return false;
  return db.select().from(settingsValues).where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, FAMILY_OFF_KEY))).get()?.value !== "true";
}

export const setFamilyInHousehold = (on: boolean): void => write("household", FAMILY_OFF_KEY, !on);

function write(scope: string, key: string, stored: unknown): void {
  const value = JSON.stringify(stored);
  const updatedAt = new Date().toISOString();
  db.insert(settingsValues).values({ scope, key, value, hlc: "0", source: "home", updatedAt })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value, updatedAt } }).run();
}

export function excludedSources(personId: string): string[] {
  const row = db.select().from(settingsValues).where(and(eq(settingsValues.scope, `person:${personId}`), eq(settingsValues.key, EXCLUDED_KEY))).get();
  try { const value = row ? JSON.parse(row.value) : []; return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []; } catch { return []; }
}

export function setSourceIncluded(personId: string, id: string, on: boolean): void {
  const rest = excludedSources(personId).filter((entry) => entry !== id);
  write(`person:${personId}`, EXCLUDED_KEY, on ? rest : [...rest, id]);
}

/** Whether this person's feed draws from `id`. A saved YouTube video stays watchable with browsing off, as before: only the person's own
 * choice, or the household leaving Family out, removes rows. */
export function inFeed(person: PersonRow, id: string): boolean {
  if (id === "family" && !sourceOn("family")) return false;
  return !excludedSources(person.id).includes(id);
}

/** Which source each library row or made clip came from. A row that is not a library item is a clip made at home. "other" is a saved link or
 * feed that no switch here covers. */
export function sourcesOfRows(ids: readonly string[]): Map<string, string> {
  const out = new Map<string, string>(ids.map((id) => [id, "family"]));
  if (ids.length === 0) return out;
  const rows = db.select({ id: mediaItems.id, external: mediaItems.external, kind: mediaSources.kind }).from(mediaItems)
    .leftJoin(mediaSources, eq(mediaItems.sourceId, mediaSources.id)).where(inArray(mediaItems.id, [...ids])).all();
  for (const row of rows) {
    let extractor: unknown;
    try { extractor = (JSON.parse(row.external ?? "null") as { extractor?: unknown } | null)?.extractor; } catch { extractor = undefined; }
    out.set(row.id, extractor === "youtube" ? "youtube" : row.kind === "root" ? "family" : "other");
  }
  return out;
}

const pickedSource = (pick: string | undefined): string | null => (pick && pick !== "all" && videoSource(pick) ? pick : null);

/** True when this person's choice, the household's, or the chip would remove something. */
export function feedNarrowed(person: PersonRow, pick: string | undefined): boolean {
  return pickedSource(pick) !== null || !sourceOn("family") || excludedSources(person.id).length > 0;
}

export function narrowToFeed<T extends { id: string }>(person: PersonRow, rows: readonly T[], pick?: string): T[] {
  const chosen = pickedSource(pick);
  const from = sourcesOfRows(rows.map((row) => row.id));
  return rows.filter((row) => { const source = from.get(row.id)!; return (chosen === null || source === chosen) && inFeed(person, source); });
}
