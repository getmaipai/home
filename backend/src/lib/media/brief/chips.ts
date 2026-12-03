import { getFragment } from "@/lib/media/templates";
import { VIDEO_LOOKS, videoRecipeFor } from "@/lib/videos/recipes";
import type { ChipKey } from "./thinness";

export function resolveChips(chips: Record<string, string | number>): { look?: string; legacy: string[]; words: Partial<Record<ChipKey, string>>; fragmentIds: string[] } {
  const legacy: string[] = [], words: Partial<Record<ChipKey, string>> = {}, fragmentIds: string[] = [];
  let look: string | undefined;
  for (const [key, raw] of Object.entries(chips)) {
    const value = String(raw);
    if (!value || value === "none" || value === "auto") continue;
    if (key === "look") {
      const found = VIDEO_LOOKS.find((item) => item.id === value);
      if (found && found.wording) { look = found.label; words.look = found.label; }
      continue;
    }
    if (key === "camera") {
      const found = videoRecipeFor(value);
      if (found) { legacy.push(found.label); words.camera = found.label; }
      continue;
    }
    const fragment = key.startsWith("card_") || key.startsWith("look_") ? getFragment(value) : null;
    if (fragment) {
      legacy.push(fragment.prompt); fragmentIds.push(fragment.id);
      const chipKey = key.slice(key.indexOf("_") + 1) as ChipKey;
      if (["subject", "action", "framing", "camera", "lens", "light", "film_stock", "look", "grade", "atmosphere", "pace"].includes(chipKey)) words[chipKey] = fragment.prompt;
    }
  }
  return { ...(look ? { look } : {}), legacy, words, fragmentIds };
}
