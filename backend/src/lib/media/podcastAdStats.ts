// AD-STATS-01: how much ad time an episode holds, how much of it a person's player really skipped, and the household's totals. Two different
// numbers, and the screens say which is which: "skipped" counts the ad breaks a player jumped over (one row per person, episode and break start in
// `podcast_ad_skips`), "found" counts the ad time the Stack detected in saved episodes whether or not anyone listened. Only accepted ranges count:
// a range the Stack held for review or a person rejected is never added, and only the kinds a listener thinks of as ads (ad, sponsor, bumper).
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, podcastAdSkips } from "@/db/schema";
import { resolveLocale } from "@/lib/locale";
import type { PersonRow } from "@/types";

export const AD_KINDS: ReadonlySet<string> = new Set(["ad", "sponsor", "bumper"]);
export const isAcceptedAdRange = (range: { kind?: string; status?: string }): boolean => AD_KINDS.has(range.kind ?? "") && range.status !== "held" && range.status !== "rejected";

type Range = { kind: string; startSec: number; endSec: number; status?: string; mode?: string };
/** The skip plan as `skipPlanFor` gives it: its ranges carry the person's own mode for each kind. */
export type PlanLike = { state: string; ranges?: ReadonlyArray<Range> };
const adRangesOf = (plan: PlanLike): Range[] => (plan.state === "ready" ? (plan.ranges ?? []).filter(isAcceptedAdRange) : []);
const length = (range: Range): number => Math.max(0, range.endSec - range.startSec);

export interface EpisodeAdInfo {
  /** Ad time the Stack found in this episode (accepted ranges only). */
  found_seconds: number;
  /** How many ad breaks were found (accepted ranges only). */
  found_count: number;
  /** The part of it this person's settings skip by themselves. */
  will_skip_seconds: number;
  /** Ad time this person's player has really skipped in this episode. */
  skipped_seconds: number;
  /** True when ads were found that this person's settings would not skip: "Play without ads" is useful. */
  can_play_clean: boolean;
}

export function episodeAdInfo(plan: PlanLike, personId: string, mediaItemId: string): EpisodeAdInfo {
  const ranges = adRangesOf(plan);
  const found = ranges.reduce((sum, range) => sum + length(range), 0);
  const willSkip = ranges.filter((range) => range.mode === "skip").reduce((sum, range) => sum + length(range), 0);
  return { found_seconds: found, found_count: ranges.length, will_skip_seconds: willSkip, skipped_seconds: skippedSeconds(personId, mediaItemId), can_play_clean: found > 0 && willSkip < found };
}

function skippedSeconds(personId: string, mediaItemId: string): number {
  const row = db.select({ total: sql<number>`coalesce(sum(${podcastAdSkips.seconds}), 0)` }).from(podcastAdSkips).where(and(eq(podcastAdSkips.personId, personId), eq(podcastAdSkips.mediaItemId, mediaItemId))).get();
  return Number(row?.total ?? 0);
}

/** A player skipped (or, with `undo`, gave back) the ad breaks that start within [startSec, endSec). The length counted is the plan's own, never the browser's claim. */
export function recordAdSkip(plan: PlanLike, person: PersonRow, mediaItemId: string, input: { startSec: number; endSec?: number; undo?: boolean }): { skipped_seconds: number } {
  if (!Number.isFinite(input.startSec) || input.startSec < 0) return { skipped_seconds: skippedSeconds(person.id, mediaItemId) };
  if (input.undo) {
    const end = input.endSec !== undefined && Number.isFinite(input.endSec) && input.endSec > input.startSec ? input.endSec : input.startSec + 1;
    db.delete(podcastAdSkips).where(and(eq(podcastAdSkips.personId, person.id), eq(podcastAdSkips.mediaItemId, mediaItemId), gte(podcastAdSkips.startSec, Math.floor(input.startSec) - 1), sql`${podcastAdSkips.startSec} < ${Math.ceil(end)}`)).run();
    return { skipped_seconds: skippedSeconds(person.id, mediaItemId) };
  }
  const range = adRangesOf(plan).find((entry) => Math.abs(entry.startSec - input.startSec) <= 1.5);
  if (range) {
    const startSec = Math.round(range.startSec), stamp = new Date().toISOString();
    db.insert(podcastAdSkips).values({ personId: person.id, mediaItemId, startSec, kind: range.kind, seconds: Math.round(length(range)), skippedAt: stamp })
      .onConflictDoUpdate({ target: [podcastAdSkips.personId, podcastAdSkips.mediaItemId, podcastAdSkips.startSec], set: { seconds: Math.round(length(range)), skippedAt: stamp } }).run();
  }
  return { skipped_seconds: skippedSeconds(person.id, mediaItemId) };
}

export interface HouseholdAdTotals { this_week: number; this_month: number; all_time: number; episodes: number; by_show: Map<string, number> }

/** What every person's player has skipped, summed for the household. `now` is a parameter so a test can pin the windows. */
export function householdAdTotals(allowedMediaIds: ReadonlySet<string>, now = Date.now()): HouseholdAdTotals {
  const rows = allowedMediaIds.size ? db.select({ mediaItemId: podcastAdSkips.mediaItemId, seconds: podcastAdSkips.seconds, skippedAt: podcastAdSkips.skippedAt, sourceId: mediaItems.sourceId })
    .from(podcastAdSkips).innerJoin(mediaItems, eq(mediaItems.id, podcastAdSkips.mediaItemId)).where(inArray(podcastAdSkips.mediaItemId, [...allowedMediaIds])).all() : [];
  const totals: HouseholdAdTotals = { this_week: 0, this_month: 0, all_time: 0, episodes: new Set(rows.map((row) => row.mediaItemId)).size, by_show: new Map() };
  for (const row of rows) {
    const at = Date.parse(row.skippedAt);
    totals.all_time += row.seconds;
    if (at >= now - 7 * 86400000) totals.this_week += row.seconds;
    if (at >= now - 30 * 86400000) totals.this_month += row.seconds;
    totals.by_show.set(row.sourceId, (totals.by_show.get(row.sourceId) ?? 0) + row.seconds);
  }
  return totals;
}

// ---- the words a row shows (server text, in the person's language; the screens that Home draws itself use the catalogs) --------------

const spanish = (person: PersonRow): boolean => /^es(?:-|$)/i.test(resolveLocale(person));

/** "38 min", "1 hr 4 min", "45 sec": a length in plain words. */
export function plainLength(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} sec`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return rest ? `${hours} hr ${rest} min` : `${hours} hr`;
}
/** "6:12", "1:04:09": a clock reading. */
export function clockLength(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  const two = (value: number) => String(value).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** The one line under an episode's title: what was skipped, what will be, or how much of the length is ads. Empty when nothing was found. */
export function adLineFor(info: EpisodeAdInfo, durationS: number | null, person: PersonRow): string {
  const es = spanish(person);
  if (info.skipped_seconds > 0) return es ? `Omitidos ${clockLength(info.skipped_seconds)} de anuncios` : `Skipped ${clockLength(info.skipped_seconds)} of ads`;
  if (info.found_seconds <= 0) return "";
  if (info.will_skip_seconds > 0) return es ? `${plainLength(info.will_skip_seconds)} de anuncios se omitirán` : `${plainLength(info.will_skip_seconds)} of ads will be skipped`;
  const ads = es ? `${plainLength(info.found_seconds)} de anuncios` : `${plainLength(info.found_seconds)} of ads`;
  return durationS && durationS > 0 ? `${plainLength(durationS)}, ${ads}` : ads;
}

// ---- AD-MARK-01: the status marks on an episode row (played, saved on the hub, ads) ----

export type AdState = "not_scanned" | "scanning" | "found" | "stripped" | "clean";
/** Where an episode stands for ads: not looked at, being looked at, ads found but kept, ads that this person's settings skip, or nothing to skip. */
export function adStateOf(planState: string, info: EpisodeAdInfo, preparing: boolean): AdState {
  // Only real work counts as scanning (the Stack is on it). An old "queued" row nobody is working on is simply not scanned, and Clean ads can start it.
  if (preparing) return "scanning";
  if (planState === "ready" || planState === "nothing_found") {
    if (info.found_seconds <= 0) return "clean";
    // Stripped means this person's settings skip them now: turning skipping off for an episode makes it "found" again, whatever was skipped before.
    return info.will_skip_seconds > 0 ? "stripped" : "found";
  }
  return "not_scanned";
}

export interface EpisodeMark { id: string; icon: string; label: string; tone: "muted" | "warn" | "ok" | "accent"; badge?: number | string; busy?: boolean; progress?: number }

/** The small icons at the end of a row's meta line. The ad mark is always there so "not scanned" is visible; played and saved appear when they apply. */
export function episodeMarks(person: PersonRow, flags: { played: boolean; saved: boolean }, ad: { state: AdState; count: number; stage?: string; progress?: number | null } | null): EpisodeMark[] {
  const es = spanish(person);
  const marks: EpisodeMark[] = [];
  if (flags.played) marks.push({ id: "played", icon: "check", label: es ? "Reproducido" : "Played", tone: "muted" });
  // A scanned episode is on the hub by definition, so the broom says it all; the download arrow shows only while the ad mark is not scanned.
  const scanned = ad !== null && ad.state !== "not_scanned";
  if (flags.saved && !scanned) marks.push({ id: "saved", icon: "download", label: es ? "Guardado en el hub" : "Saved on the hub", tone: "muted" });
  if (ad) {
    const words: Record<AdState, [string, string]> = {
      not_scanned: ["Not scanned for ads. Tap for details", "Sin analizar. Toca para ver detalles"],
      scanning: ["Scanning for ads", "Buscando anuncios"],
      found: ["Ads found, not skipped. Tap for details", "Anuncios encontrados, sin omitir. Toca para ver detalles"],
      stripped: ["Ads skipped. Tap for details", "Anuncios omitidos. Toca para ver detalles"],
      clean: ["No ads found", "Sin anuncios"],
    };
    marks.push({
      id: "ads", icon: "broom", label: ad.state === "scanning" && ad.stage ? `${ad.stage}${typeof ad.progress === "number" && ad.progress > 0 ? ` ${ad.progress}%` : ""}` : words[ad.state][es ? 1 : 0],
      tone: ad.state === "found" ? "warn" : ad.state === "stripped" ? "ok" : ad.state === "scanning" ? "accent" : "muted",
      ...(ad.count > 0 && (ad.state === "found" || ad.state === "stripped") ? { badge: ad.count } : {}),
      ...(ad.state === "not_scanned" ? { badge: "?" } : {}),
      ...(ad.state === "scanning" ? { busy: true, ...(typeof ad.progress === "number" ? { progress: ad.progress } : {}) } : {}),
    });
  }
  return marks;
}
