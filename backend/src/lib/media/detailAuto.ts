// DETAIL-LIB-01 (2026-11-30): the "auto" rules of the film detail library, as data the shared prompt writer (promptWriter.ts) reads.
// This is NOT a second writer: it only picks catalog fragments whose own `auto` rule fits the scene and returns them as short phrases
// plus a label for the "Added: ..." line. The writer decides how to weave them in. Order of precedence: the person's own words, then
// the chips the person chose (a group already chosen is never added to), then these add-ons. At most 3 per shot. A typed prompt is never
// edited here; the writer runs only when the person asks or leaves the box empty.
import type { PersonRow } from "@/types";
import { listFragments, type FragmentRecord } from "@/lib/media/templates";

export interface SceneFacts {
  outdoors: boolean; window: boolean; night: boolean; old: boolean; weather: boolean;
  closeUp: boolean; establishing: boolean; walk: boolean; hair: boolean; lastShot: boolean; timePasses: boolean; twoMaterials: boolean;
}
export const MAX_AUTO_DETAILS = 3;
const has = (text: string, words: string[]): boolean => new RegExp(`\\b(?:${words.join("|")})\\b`, "i").test(text);

/** Plain reading of the person's words (or the place record's words) into the facts the rules ask about. */
export function inferScene(words: string, extra: Partial<SceneFacts> = {}): SceneFacts {
  const facts: SceneFacts = {
    outdoors: has(words, ["outside", "outdoors?", "field", "park", "garden", "beach", "forest", "street", "yard", "meadow", "hill", "road", "backyard", "farm"]),
    window: has(words, ["windows?", "curtains?"]),
    night: has(words, ["night", "moonlit", "midnight"]),
    old: has(words, ["old", "abandoned", "shed", "attic", "dusty", "cellar", "barn", "ruins?"]),
    weather: has(words, ["rain(?:ing|y)?", "fog(?:gy)?", "snow(?:ing|y)?", "mist(?:y)?"]),
    closeUp: has(words, ["close-up", "close up", "closeup", "face"]),
    establishing: has(words, ["establishing", "wide shot", "wide view", "landscape", "skyline"]),
    walk: has(words, ["walks?", "walking", "carries", "carrying", "steps?", "marches", "hikes?"]),
    hair: has(words, ["girl", "woman", "man", "boy", "child", "hair", "she", "he", "person"]),
    lastShot: false, timePasses: has(words, ["years? later", "time passes", "months? later", "seasons?"]), twoMaterials: has(words, ["hand on", "metal", "wood", "steel", "fabric"]),
    ...extra,
  };
  return facts;
}

const RULES: Record<string, (f: SceneFacts) => boolean> = {
  outdoors: (f) => f.outdoors, window_indoors: (f) => f.window && !f.outdoors, night: (f) => f.night, old_place: (f) => f.old,
  close_up: (f) => f.closeUp, establishing: (f) => f.establishing, walk_or_carry: (f) => f.walk, last_shot: (f) => f.lastShot,
  hair_visible: (f) => f.hair && f.outdoors, place_weather: (f) => f.weather, place_light: () => false, two_materials: (f) => f.twoMaterials, time_passes: (f) => f.timePasses,
};
// Which groups win first when more than three rules fire: light and air first, small touches last.
const PRIORITY = ["light", "air", "atmosphere", "depth", "pace", "hair", "texture", "match"];
const GROUP_KEY = (group: string): string => (group === "time_of_day" ? "light" : group);

export interface AutoDetail { id: string; group: FragmentRecord["group"]; label: string; prompt: string }

/** `chosen` is the ids of the fragments the person picked on the chips; a group they chose, or turned off, gets no add-on. */
export function autoDetails(input: { actor: PersonRow; words: string; chosen: string[]; scene?: Partial<SceneFacts>; off?: string[]; max?: number }): AutoDetail[] {
  const facts = inferScene(input.words, input.scene);
  const all = listFragments({ actor: input.actor });
  const taken = new Set(input.chosen.map((id) => all.find((row) => row.id === id)).filter((row): row is FragmentRecord => Boolean(row)).map((row) => GROUP_KEY(row.group)));
  const off = new Set(input.off ?? []);
  const picks: AutoDetail[] = [];
  for (const group of PRIORITY) {
    if (taken.has(group) || off.has(group)) continue;
    const row = all.find((r) => GROUP_KEY(r.group) === group && r.auto && RULES[r.auto.when]?.(facts) && !has(input.words, r.auto.unless_words ?? ["\\u0000"]));
    if (row) picks.push({ id: row.id, group: row.group, label: row.title, prompt: row.prompt });
  }
  return picks.slice(0, input.max ?? MAX_AUTO_DETAILS);
}
