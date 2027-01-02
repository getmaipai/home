import type { SurveyThing } from "@/lib/placeMemory";
/** Stable vocabulary for matching room landmarks and naming newly found places. */
const SYNONYMS: Record<string, string> = {
  "macbook": "laptop", "notebook computer": "laptop",
  "sofa": "couch", "monitor": "computer monitor", "television": "tv", "ceiling light": "ceiling light", "light fixture": "ceiling light",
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


export type PlacePrior = { height: "floor" | "low" | "eye" | "high"; companions: string[]; avoid: string[]; rivals: string[] };
const EYE: PlacePrior = { height: "eye", companions: [], avoid: [], rivals: [] };
const PRIOR_ROWS: Record<string, Partial<PlacePrior>> = {
  tv: { height: "eye", avoid: ["couch"], rivals: ["computer monitor", "window", "framed picture", "mirror"] }, "computer monitor": { height: "eye", companions: ["desk", "keyboard", "mouse"] },
  window: { height: "eye", companions: ["curtain", "blinds"] }, "framed picture": { height: "eye" }, mirror: { height: "eye" }, couch: { height: "low", companions: ["coffee table", "tv"] },
  chair: { height: "low", companions: ["table", "desk"] }, bed: { height: "low", companions: ["nightstand", "lamp"] }, table: { height: "low", companions: ["chair", "cup", "book"] }, desk: { height: "low", companions: ["computer monitor", "keyboard", "mouse", "laptop"] },
  floor: { height: "floor" }, rug: { height: "floor" }, shoes: { height: "floor" }, basket: { height: "floor" }, pet: { height: "low" }, dog: { height: "low" }, cat: { height: "low" },
  ceiling: { height: "high" }, "ceiling light": { height: "high" }, "ceiling fan": { height: "high" }, shelf: { height: "eye" }, cabinet: { height: "eye" }, fridge: { height: "eye" }, oven: { height: "low" }, sink: { height: "low" }, toilet: { height: "low" }, door: { height: "eye" }, plant: { height: "low" }, "potted plant": { height: "low" }, lamp: { height: "eye" }, clock: { height: "high" }, book: { height: "low" }, laptop: { height: "low", companions: ["desk", "keyboard", "mouse"] }, keyboard: { height: "low", companions: ["computer monitor", "desk"] }, mouse: { height: "low", companions: ["computer monitor", "desk"] }, phone: { height: "low" }, cup: { height: "low" }, bottle: { height: "low" }, microwave: { height: "eye" }, toaster: { height: "low" }, refrigerator: { height: "eye" }, stairs: { height: "floor" }, counter: { height: "low" }, sofa: { height: "low" }, "dining table": { height: "low" }, "tv stand": { height: "low" },
};
const priorCache = new Map<string, PlacePrior>();
const PRIORS_KEY = "_perception.unknown_priors";
function storedPriors(): Record<string, PlacePrior> {
  const raw = db.select({ value: settingsValues.value }).from(settingsValues).where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, PRIORS_KEY))).get()?.value;
  try { const parsed = JSON.parse(raw ?? "{}"); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, PlacePrior> : {}; } catch { return {}; }
}
export function priorFor(label: string): PlacePrior {
  const key = label.trim().toLowerCase();
  const known = PRIOR_ROWS[key];
  if (known) return { ...EYE, ...known, companions: [...(known.companions ?? [])], avoid: [...(known.avoid ?? [])], rivals: [...(known.rivals ?? [])] };
  const value = priorCache.get(key) ?? storedPriors()[key];
  if (value) priorCache.set(key, value);
  return value ?? { ...EYE, companions: [], avoid: [], rivals: [] };
}
export function rememberPrior(label: string, prior: Partial<PlacePrior>): void {
  const key = label.trim().toLowerCase();
  const height = ["floor", "low", "eye", "high"].includes(String(prior.height)) ? prior.height! : "eye";
  const value = { height, companions: (prior.companions ?? []).filter((x) => typeof x === "string").slice(0, 5), avoid: [], rivals: [] } as PlacePrior;
  priorCache.set(key, value);
  const values = { ...storedPriors(), [key]: value };
  const serialized = JSON.stringify(values), now = new Date().toISOString();
  db.insert(settingsValues).values({ scope: "household", key: PRIORS_KEY, value: serialized, hlc: "0", source: "home", updatedAt: now }).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: serialized, updatedAt: now } }).run();
}

export function __resetPriorCacheForTests(): void { priorCache.clear(); priorRequests.clear(); }
export function __priorRequestCountForTests(): number { return priorRequests.size; }


const priorRequests = new Map<string, Promise<void>>();
/** Starts a short, words-only background guess. Search never waits for this model call. */
export function requestUnknownPrior(label: string): void {
  const key = label.trim().toLowerCase();
  if (PRIOR_ROWS[key] || priorCache.has(key) || priorRequests.has(key)) return;
  const task = (async () => {
    try {
      const { complete } = await import("@/lib/llm");
      const reply = await complete("chat", [
        { role: "system", content: 'Return strict JSON only: {"height":"floor|low|eye|high","companions":["short object labels"]}. Use only the object word, no image or personal details.' },
        { role: "user", content: `Suggest the usual height and up to three nearby household object labels for: ${key}` },
      ], { timeoutMs: 1200, max_tokens: 80 });
      if (!reply.ok) return;
      const parsed: unknown = JSON.parse(reply.value.text.trim());
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const value = parsed as { height?: unknown; companions?: unknown };
      if (!["floor", "low", "eye", "high"].includes(String(value.height)) || !Array.isArray(value.companions) || value.companions.some((x) => typeof x !== "string")) return;
      rememberPrior(key, { height: value.height as PlacePrior["height"], companions: value.companions.slice(0, 3) as string[] });
    } catch { /* A failed local prior guess leaves the eye-height default. */ }
  })().finally(() => priorRequests.delete(key));
  priorRequests.set(key, task);
}
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";

/** The robot names the room from the things that make it its own. A person can rename it. */
export function nameFor(things: SurveyThing[]): string {
  const labels = fixedFirstLabels(things.filter((one) => one.class === "object").map((one) => one.label)).slice(0, 2);
  if (labels.length === 0) return "A new room";
  return `The room with the ${labels.join(" and the ")}`;
}
