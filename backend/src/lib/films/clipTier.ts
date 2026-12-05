// The level a film's clips are made at. A film is a picture people watch, so its clips ask for the better level (Boost, 768x448) unless the
// household chose Reduced; the length may cap the seconds of a clip but never silently drops it to the smaller Standard size.
import { featureLevel, type FeatureLevel } from "@/lib/featureLevels";
import { maxSecondsFor, type VideoQuality } from "@/lib/videos/quality";

/** "detailed" (Boost) for every household level except Reduced. */
export function filmClipQuality(level: FeatureLevel = featureLevel("video")): VideoQuality {
  return level === "reduced" ? "quick" : "detailed";
}

/** The most seconds one film clip can run at that level (Boost: 5 s); the planner spreads a longer line over more shots. */
export function filmClipCeiling(level: FeatureLevel = featureLevel("video")): number {
  return maxSecondsFor(filmClipQuality(level), filmClipQuality(level) === "detailed" ? "ltx25" : "wan");
}

/**
 * The tier a film clip asks for. `quality` alone changes nothing at the Stack: the job's level (and so its size) comes from the tier (`jobTier` keeps Standard
 * whenever no tier is named), so a film names Boost outright unless the household chose Reduced. A person who may not use Boost is lowered by the tier check.
 */
export function filmClipTier(level: FeatureLevel = featureLevel("video")): "boost" | undefined {
  return filmClipQuality(level) === "detailed" ? "boost" : undefined;
}

export type FilmClipTier = "max" | "boost" | "standard";
export const filmCapacityRefusals = new Set(["never_fits", "no_memory", "out_of_memory"]);
export const filmFallbackNote = (size: string): string => `Made at ${size}; the Better level was not available right now.`;

/** Retry a Max film clip down the existing tier ladder only for a Stack capacity refusal. */
export async function makeFilmClipWithFallback<T>(input: {
  householdLevel: FeatureLevel;
  holdsMax: boolean;
  make: (tier: FilmClipTier) => Promise<T>;
  refusalCode: (error: unknown) => string | null;
}): Promise<{ value: T; tier: FilmClipTier; fellBack: boolean }> {
  const tiers: FilmClipTier[] = input.householdLevel === "max" && input.holdsMax ? ["max", "boost", "standard"] : ["boost"];
  for (let index = 0; index < tiers.length; index++) {
    const tier = tiers[index]!;
    try { return { value: await input.make(tier), tier, fellBack: index > 0 }; }
    catch (error) {
      if (!filmCapacityRefusals.has(input.refusalCode(error) ?? "") || index === tiers.length - 1) throw error;
    }
  }
  throw new Error("Film clip tier ladder was empty.");
}
