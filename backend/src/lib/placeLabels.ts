/** Stable vocabulary for matching room landmarks and naming newly found places. */
const SYNONYMS: Record<string, string> = {
  "macbook": "laptop", "notebook computer": "laptop", "notebook": "laptop", "computer": "laptop",
  "sofa": "couch", "monitor": "tv", "television": "tv", "ceiling light": "ceiling light", "light fixture": "ceiling light",
  "ceiling fan": "ceiling fan", "fan": "ceiling fan", "refrigerator": "fridge", "couch": "couch",
};

export function canonicalPlaceLabel(value: string): string {
  const clean = value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  return SYNONYMS[clean] ?? clean;
}

const FIXED = new Set(["door", "window", "bed", "couch", "fridge", "oven", "sink", "toilet", "cabinet", "shelf", "tv", "ceiling light", "ceiling fan"]);
const FURNITURE = new Set(["chair", "table", "desk"]);
const MOVABLE = new Set(["keyboard", "mouse", "laptop", "phone", "cup", "book", "bottle"]);

export function placeThingWeight(label: string): number {
  const canonical = canonicalPlaceLabel(label);
  if (FIXED.has(canonical)) return 1;
  if (FURNITURE.has(canonical)) return 0.4;
  if (MOVABLE.has(canonical)) return 0.1;
  return 0.1;
}

export function fixedFirstLabels(labels: string[]): string[] {
  return [...new Set(labels.map(canonicalPlaceLabel))].sort((a, b) => placeThingWeight(b) - placeThingWeight(a));
}
