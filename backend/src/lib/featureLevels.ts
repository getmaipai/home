// MODES-DEFAULTS-01: the level a feature runs at when nobody names one comes from the Stack's feature record, and from nowhere else.
// Pictures and video used to keep a household setting for this (`generation.picture_tier`, `generation.video_tier`, "Level when nobody says").
// That is gone: a feature's level is Standard, or whatever an admin pinned it to (Settings, AI and media, AI and models, Modes, or the Stack's own page).
// This file is a small in-memory copy of the Stack's answer (refreshed every 30 seconds and after a change made through Home), the same shape as
// lib/stackChoiceSnapshot.ts: a cache, never a store. While the Stack cannot be read the last known level stays, and before the first answer it is Standard.
// The one-time move of an old household value to a Stack pin lives here too (retried each start until the Stack answers).
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { forwardToStack, StackChoicesError } from "@/lib/stackChoicesForward";
import { isStackConfigured } from "@/lib/stackEngine";

export type FeatureLevel = "reduced" | "standard" | "boost" | "max";
const known = new Map<string, FeatureLevel>();
const pinnedFeatures = new Set<string>();

/** The level a feature runs at when nobody says: its pin, else Standard. Synchronous, so the turn pipeline can ask. */
export function featureLevel(feature: string): FeatureLevel {
  return known.get(feature) ?? "standard";
}
/** The level an admin pinned a feature to, or null when it is automatic. A pin keeps the feature at that level until it is undone: a request cannot go above or below it. */
export function featurePin(feature: string): FeatureLevel | null {
  return pinnedFeatures.has(feature) ? (known.get(feature) ?? null) : null;
}
/** The old "quick or detailed" word for the makers that still say it: Standard is quick, Boost is detailed. */
export const qualityOfLevel = (level: FeatureLevel): "quick" | "detailed" => (level === "boost" ? "detailed" : "quick");

export function setFeatureLevelSnapshot(view: { modes?: Array<{ feature: string; level?: FeatureLevel; pinned?: boolean }> } | null): void {
  if (!view?.modes) return;
  known.clear(); pinnedFeatures.clear();
  for (const row of view.modes) if (row.level) { known.set(row.feature, row.level); if (row.pinned) pinnedFeatures.add(row.feature); }
}
/** Tests: `levels` are the levels in force; a level listed in `pinned` is a pin (or leave `pinned` out to pin every listed level, which is what a Boost default means). */
export function __resetFeatureLevelsForTests(levels: Record<string, FeatureLevel> = {}, pinned: string[] = Object.keys(levels)): void {
  known.clear(); pinnedFeatures.clear();
  for (const [feature, level] of Object.entries(levels)) { known.set(feature, level); if (pinned.includes(feature)) pinnedFeatures.add(feature); }
}

const MARKER_KEY = "__migration.feature_levels_01";
/** Old household values, per Stack feature: the retired tier key and the older quality key that carried "detailed". */
const OLD_VALUES: ReadonlyArray<{ feature: string; tierKey: string; qualityKey: string }> = [
  { feature: "pictures", tierKey: "generation.picture_tier", qualityKey: "generation.picture_quality" },
  { feature: "video", tierKey: "generation.video_tier", qualityKey: "generation.video_quality" },
];
const rawValue = (key: string): unknown => {
  const row = db.select({ value: settingsValues.value }).from(settingsValues).where(eq(settingsValues.key, key)).get();
  if (!row) return undefined;
  try { return JSON.parse(row.value); } catch { return row.value; }
};

/** Features whose old stored value said Boost. Pure of the Stack, so the test can read it. */
export function oldBoostFeatures(): string[] {
  return OLD_VALUES.filter((old) => rawValue(old.tierKey) === "boost" || (rawValue(old.tierKey) === undefined && rawValue(old.qualityKey) === "detailed")).map((old) => old.feature);
}

/** Moves an old Boost to a Stack pin once, then drops the retired rows. A feature the Stack already pins is left as the admin set it. Returns false until it is done. */
export async function ensureFeatureLevelsMigrated(): Promise<boolean> {
  const done = db.select({ key: settingsValues.key }).from(settingsValues).where(and(eq(settingsValues.scope, "system"), eq(settingsValues.key, MARKER_KEY))).get();
  if (done) return true;
  const current = (await forwardToStack("GET", "/stack/v1/modes")).body as { modes?: Array<{ feature: string; pinned?: boolean }> };
  const pinned = new Set((current.modes ?? []).filter((row) => row.pinned).map((row) => row.feature));
  for (const feature of oldBoostFeatures()) {
    if (pinned.has(feature)) continue;
    await forwardToStack("PUT", `/stack/v1/modes/${encodeURIComponent(feature)}`, { level: "boost", pinned: true, held_by: "migration" });
  }
  db.delete(settingsValues).where(inArray(settingsValues.key, OLD_VALUES.map((old) => old.tierKey))).run();
  db.insert(settingsValues).values({ scope: "system", key: MARKER_KEY, value: "true", hlc: nextHlc(), source: "migration", setBy: null, updatedAt: new Date().toISOString() }).run();
  return true;
}

let refreshing: Promise<void> | null = null;
/** Reads the Stack's records into the cache. A Stack that cannot answer leaves the last known levels in place. */
export function refreshFeatureLevels(): Promise<void> {
  refreshing ??= (async () => {
    try {
      if (!isStackConfigured()) return;
      if (!(await ensureFeatureLevelsMigrated())) return;
      setFeatureLevelSnapshot((await forwardToStack("GET", "/stack/v1/modes")).body as never);
    } catch (error) {
      if (!(error instanceof StackChoicesError)) throw error;
    } finally { refreshing = null; }
  })();
  return refreshing;
}

let timer: ReturnType<typeof setInterval> | null = null;
let lastRefreshWarning = "";
/** The sync keeps going after a failure; each distinct reason is logged once so a stale cache is never silent. */
function warnRefreshFailed(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  if (message === lastRefreshWarning) return;
  lastRefreshWarning = message;
  console.warn(`[feature levels] the refresh failed, so the last known levels stay in use: ${message}`);
}
/** Boot: carry an old value over once (retried until the Stack answers) and keep the cache fresh. */
export function startFeatureLevelSync(): void {
  if (timer) return;
  void refreshFeatureLevels().catch(warnRefreshFailed);
  timer = setInterval(() => { void refreshFeatureLevels().catch(warnRefreshFailed); }, 30_000);
  timer.unref?.();
}
