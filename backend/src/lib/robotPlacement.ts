// PLACEMENT-01: where a robot stands, as the robot's own guess (commons bot-host presence/placement.py): on something low, on
// something raised, or unknown. The robot sends it with its scene pictures once it has seen enough faces to tell; being picked up
// forgets it. Home only words it, always as a guess, and says nothing at all when it is unknown. Kept in memory, per robot.
export type PlacementSurface = "low" | "raised";
interface Held { surface: PlacementSurface; confidence: number; at: number; offered: boolean }

const MAX_ROBOTS = 200;
const placements = new Map<string, Held>();

/** The robot's report. Anything that is not a known surface with a confidence changes nothing: unknown never erases, a lift does. */
export function notePlacement(deviceId: string, surface: unknown, confidence: unknown, now = Date.now()): void {
  const sure = typeof confidence === "number" ? confidence : Number.NaN;
  if ((surface !== "low" && surface !== "raised") || !(sure > 0 && sure <= 1)) return;
  const old = placements.get(deviceId);
  if (placements.size >= MAX_ROBOTS && !old) placements.delete(placements.keys().next().value!);
  placements.set(deviceId, { surface, confidence: sure, at: now, offered: old?.surface === surface ? old.offered : false });
}

/** The robot was picked up: wherever it stood is over. */
export function clearPlacement(deviceId: string): void { placements.delete(deviceId); }
export function clearPlacementsForTests(): void { placements.clear(); }

const WHERE: Record<PlacementSurface, string> = {
  low: "on something low, the floor or a low step: faces appear well above it",
  raised: "on something raised, like a table or a shelf: faces appear about level with it",
};

/** The fact alone, for a line written about being set down. Null when the robot cannot tell. */
export function placementFact(deviceId: string): string | null {
  const held = placements.get(deviceId);
  if (!held) return null;
  return `It seems to be standing ${WHERE[held.surface]} (${held.confidence >= 0.7 ? "fairly sure" : "a weak guess"}).`;
}

/**
 * The line for a turn's scene block. The first turn after a placement is told it is new and may remark on it once; later turns
 * carry it as plain background, so a question about it can still be answered. Null when unknown: nothing is said about position.
 */
export function placementSceneLine(deviceId: string): string | null {
  const held = placements.get(deviceId);
  if (!held) return null;
  const fact = `Where the robot stands is a guess from how high faces appear, never a certainty: ${WHERE[held.surface]} (${held.confidence >= 0.7 ? "fairly sure" : "a weak guess"}).`;
  if (held.offered) return `${fact} Speak of it only if asked, and as a guess.`;
  held.offered = true;
  return `${fact} This is new since it was set down: you may remark on it once in your own words, as a guess, or leave it unsaid.`;
}
