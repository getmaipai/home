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
