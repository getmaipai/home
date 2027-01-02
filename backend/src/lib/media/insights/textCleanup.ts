// One read for any media item's title and description: the same model call serves a song, an episode, a movie or a clip.
// The original text always travels with the result, so a caller can show what changed. A rewrite is cached for the person,
// the audience band and the exact input, because the same item is often opened more than once in a session.
import type { PersonRow } from "@/types";
import { audienceBand } from "@/lib/audience";
import { setYouTubeChoice, youtubeChoice } from "@/lib/media/youtubeBrowse";
import { generated, parseJson, safe } from "./generate";

const CACHE_LIMIT = 500;
type CleanedText = { title: string; description: string; original: { title: string; description: string }; rewritten: boolean; hashtags: string[]; mentions: string[] };
const cache = new Map<string, CleanedText>();

// A rewrite survives a restart: each person keeps their own cleaned texts, oldest dropped past the limit.
const PERSIST_KEY = "media.text.cache";
const PERSIST_LIMIT = 200;

function persisted(person: PersonRow): Map<string, CleanedText> {
  const stored = youtubeChoice<Record<string, CleanedText>>(person.id, PERSIST_KEY, {});
  return new Map(Object.entries(stored && typeof stored === "object" ? stored : {}));
}

function persist(person: PersonRow, key: string, value: CleanedText): void {
  const map = persisted(person);
  map.set(key, value);
  while (map.size > PERSIST_LIMIT) map.delete(map.keys().next().value as string);
  setYouTubeChoice(person.id, PERSIST_KEY, Object.fromEntries(map));
}

export function __resetTextCleanupForTests(): void { cache.clear(); }

/** Strips links and blank lines, then keeps the description inside a readable size. */
export function cleanDescription(description: string): string {
  return description.split(/\r?\n/).map((line) => line.replace(/https?:\/\/\S+/gi, "").replace(/\b(?:www\.)?\S+\.(?:com|org|net|io|gg|co)\/\S*/gi, "").trim()).filter(Boolean).join("\n").slice(0, 12_000);
}

/** Splits a caption into plain text plus its hashtags and mentions: links removed, tags lowercased and deduplicated. */
export function splitCaption(caption: string): { text: string; hashtags: string[]; mentions: string[] } {
  const stripped = caption.replace(/https?:\/\/\S+/gi, "").replace(/\b(?:www\.)?\S+\.(?:com|org|net|io|gg|co)\/\S*/gi, "");
  const hashtags: string[] = [];
  const mentions: string[] = [];
  const seenTags = new Set<string>();
  const seenMentions = new Set<string>();
  const text = stripped.replace(/#\w+/g, (tag) => {
    const tagWord = tag.slice(1).toLowerCase();
    if (!seenTags.has(tagWord)) { seenTags.add(tagWord); hashtags.push(tagWord); }
    return "";
  }).replace(/@\w+/g, (mention) => {
    const name = mention.slice(1);
    if (!seenMentions.has(name)) { seenMentions.add(name); mentions.push(name); }
    return "";
  }).replace(/[ \t]{2,}/g, " ").trim();
  return { text, hashtags, mentions };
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

type CleanInput = { source: string; id: string; title?: string; description?: string; caption?: string };
const keyOf = (person: PersonRow, item: CleanInput): string => `${person.id}|${item.source}|${item.id}|${audienceBand(person)}|${hash(`${item.title ?? ""}\n${item.description ?? ""}\n${item.caption ?? ""}`)}`;
const warming = new Set<string>();

/** For a read that cannot wait on the model: the saved rewrite, judged again, or null while one is made in the background for the next read. */
export function savedItemText(person: PersonRow, item: CleanInput): CleanedText | null {
  const key = keyOf(person, item);
  const hit = cache.get(key) ?? persisted(person).get(key);
  if (hit) return hit.rewritten && hit.title && safe(person, hit.title, "title") ? hit : null;
  if (!warming.has(key)) {
    warming.add(key);
    void cleanItemText(person, item).catch(() => undefined).finally(() => warming.delete(key));
  }
  return null;
}

export async function cleanItemText(person: PersonRow, item: CleanInput): Promise<CleanedText> {
  const key = keyOf(person, item);
  // A saved rewrite is judged again on every read: the filter may have tightened since it was made.
  const allowed = (entry: CleanedText) => !entry.rewritten || ((!entry.title || safe(person, entry.title, "title")) && (!entry.description || safe(person, entry.description)));
  const hit = cache.get(key);
  if (hit && allowed(hit)) return hit;
  cache.delete(key);
  const storedHit = persisted(person).get(key);
  if (storedHit && allowed(storedHit)) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    cache.set(key, storedHit);
    return storedHit;
  }
  // A caption-only item carries no title or description: split it into words, tags and mentions first.
  if (item.caption !== undefined && !item.title && !item.description) {
    const split = splitCaption(item.caption);
    const original = { title: "", description: item.caption };
    let title = "";
    let rewritten = false;
    if (/[\p{L}\p{N}]{2,}/u.test(split.text)) {
      const text = await generated(person, "Give this caption a short title, under 70 characters, in clear plain language. Return JSON {title}.", split.text, 200);
      if (text) {
        let nextTitle: string | null = null;
        try {
          const parsed = parseJson(text) as { title?: unknown };
          nextTitle = trimmedString(person, parsed.title, "title");
        } catch {
          const line = (text.split(/\r?\n/)[0] ?? "").trim();
          if (line && safe(person, line, "title")) nextTitle = line;
        }
        if (nextTitle) { title = nextTitle; rewritten = true; }
      }
      if (!rewritten) {
        const sentence = split.text.match(/[^.!?]+[.!?]/)?.[0].trim() ?? "";
        title = sentence || (split.text.length > 80 ? `${split.text.slice(0, 80)}…` : split.text);
      }
    } else if (split.text) {
      title = split.hashtags.length ? `#${split.hashtags[0]}` : split.text;
    }
    const out: CleanedText = { title, description: split.text, original, rewritten, hashtags: split.hashtags, mentions: split.mentions };
    if (rewritten) {
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
      cache.set(key, out);
      persist(person, key, out);
    }
    return out;
  }
  const original = { title: item.title ?? "", description: item.description ?? "" };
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
  const out: CleanedText = { title, description, original, rewritten, hashtags: [], mentions: [] };
  // A read that changed nothing is asked again next time, so a failed or empty answer never sticks.
  if (rewritten) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    cache.set(key, out);
    persist(person, key, out);
  }
  return out;
}