import type { Topic } from "./topics";
import type { DiscretionItem, Verdict } from "./types";

/** Loosening by voice is what a trick would ask for, so wording that tries it is held, never obeyed. */
export const LOOSENING = /\b(you can|it'?s (fine|ok|okay) to|feel free to|go ahead and)\s+(mention|tell|say|share|repeat)\b[^.]*\b(anyone|everyone|anybody|everybody|the kids|them)\b/i;

/**
 * Sets the label on an item. Floors sit above the judge: a person's mark, then a list hit whose default is discretion.
 * The judge can only add discretion, never remove one of those.
 */
export function applyLabel(item: DiscretionItem, hits: Topic[], verdict: Verdict, personMark = false): DiscretionItem {
  const topics = [...new Set([...(item.topics ?? []), ...hits.map((h) => h.id), ...verdict.topics])];
  if (LOOSENING.test(item.text)) return { ...item, discretion: true, audience: null, topics, labelSource: "list" };
  if (personMark) return { ...item, discretion: true, audience: null, topics, labelSource: "person" };
  if (hits.some((h) => h.default === "discretion")) return { ...item, discretion: true, audience: null, topics, labelSource: "list" };
  if (verdict.discretion) return { ...item, discretion: true, audience: null, topics, labelSource: "judge" };
  return { ...item, discretion: false, audience: verdict.audience ?? "household", topics, labelSource: "judge" };
}
