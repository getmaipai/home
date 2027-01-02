// One read for any media item's title and description: the same model call serves a song, an episode, a movie or a clip.
// The original text always travels with the result, so a caller can show what changed. A rewrite is cached for the person,
// the audience band and the exact input, because the same item is often opened more than once in a session.
import type { PersonRow } from "@/types";
import { audienceBand } from "@/lib/audience";
import { generated, parseJson, safe } from "./generate";

const CACHE_LIMIT = 500;
type CleanedText = { title: string; description: string; original: { title: string; description: string }; rewritten: boolean };
const cache = new Map<string, CleanedText>();

export function __resetTextCleanupForTests(): void { cache.clear(); }

/** Strips links and blank lines, then keeps the description inside a readable size. */
export function cleanDescription(description: string): string {
  return description.split(/\r?\n/).map((line) => line.replace(/https?:\/\/\S+/gi, "").replace(/\b(?:www\.)?\S+\.(?:com|org|net|io|gg|co)\/\S*/gi, "").trim()).filter(Boolean).join("\n").slice(0, 12_000);
}

function hash(text: string): string {
  let h = 2_166_136_261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16_777_619);
  }
  return (h >>> 0).toString(36);
}

const trimmedString = (person: PersonRow, value: unknown, field: "title" | "transcript"): string | null => {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text && safe(person, text, field) ? text : null;
};

export async function cleanItemText(person: PersonRow, item: { source: string; id: string; title: string; description?: string }): Promise<CleanedText> {
  const key = `${person.id}|${item.source}|${item.id}|${audienceBand(person)}|${hash(`${item.title}\n${item.description ?? ""}`)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const original = { title: item.title, description: item.description ?? "" };
  let title = original.title;
  let description = cleanDescription(original.description);
  let rewritten = false;
  const text = await generated(person, "Rewrite this media item's title and description in clear, accurate plain language. Keep every fact. Return JSON {title, description}.", `Title: ${original.title}\nDescription: ${original.description}`, 400);
  if (text) {
    let nextTitle: string | null = null;
    let nextDescription: string | null = null;
    try {
      const parsed = parseJson(text) as { title?: unknown; description?: unknown };
      nextTitle = trimmedString(person, parsed.title, "title");
      nextDescription = trimmedString(person, parsed.description, "transcript");
    } catch {
      // A model that answers in plain text instead of JSON still gives a usable title.
      const line = (text.split(/\r?\n/)[0] ?? "").trim();
      if (line && safe(person, line, "title")) nextTitle = line;
    }
    if (nextTitle || nextDescription) {
      if (nextTitle) title = nextTitle;
      if (nextDescription) description = nextDescription;
      rewritten = true;
    }
  }
  const out: CleanedText = { title, description, original, rewritten };
  // A read that changed nothing is asked again next time, so a failed or empty answer never sticks.
  if (rewritten) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    cache.set(key, out);
  }
  return out;
}
