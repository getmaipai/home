// Discretion topics (docs/design/companion/discretion-design.md). Companion-owned.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { existsSync, readFileSync } from "node:fs";

export interface Topic {
  id: string;
  name: string;
  description: string;
  examples: string[];
  near_misses: string[];
  default: "discretion" | "judge" | "never_keep";
  applies_to: string[];
  sources: string[];
  origin: string;
}

const STOP_WORDS = new Set(
  "the for with that this was were are you your his her their they them from have has had about into over what when where who how not but can will just very some any all one two".split(" "),
);

/** The first existing discretion/<file> path among the resolved spec package, two commons checkouts and the design docs. */
export function specDiscretionPath(file: string): string {
  const candidates: string[] = [];
  try {
    const require = createRequire(import.meta.url);
    candidates.push(join(dirname(require.resolve("@maipai/spec/package.json")), "discretion", file));
  } catch {
    // The spec package is not resolvable here; fall through to the checkout paths.
  }
  candidates.push(`/Users/jessetorres/Developer/github.com/getmaipai/commons/spec/discretion/${file}`);
  candidates.push(`/Users/jessetorres/Developer/github.com/getmaipai/wt/commons-calm-badger-discretion-spec/spec/discretion/${file}`);
  candidates.push(`${import.meta.dir}/../../../../docs/design/companion/discretion/${file}`);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`No discretion directory found containing ${file}. Check that the @maipai/spec package or a commons checkout is present.`);
}

/** Shipped topics from topics.json plus extra. Shipped ids win: an extra with the same id is dropped. */
export function loadTopics(extra: Topic[] = []): Topic[] {
  const raw = JSON.parse(readFileSync(specDiscretionPath("topics.json"), "utf8")) as { topics: Topic[] };
  const shipped = raw.topics;
  const shippedIds = new Set(shipped.map((t) => t.id));
  return [...shipped, ...extra.filter((t) => !shippedIds.has(t.id))];
}

/** Lowercase tokens split on non letters/digits, at least 3 chars, stop words removed. Order preserved, duplicates kept. */
export function normalizeTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
}

/** A conservative FLOOR: a topic hits when its sources include source and some example shares at least 3 tokens and half the union. */
export function listHits(text: string, source: string, topics: Topic[] = loadTopics()): Topic[] {
  const a = new Set(normalizeTokens(text));
  const hits: Topic[] = [];
  for (const topic of topics) {
    if (!topic.sources.includes(source)) continue;
    let hit = false;
    for (const example of topic.examples) {
      const b = new Set(normalizeTokens(example));
      let inter = 0;
      for (const token of a) {
        if (b.has(token)) inter += 1;
      }
      const union = a.size + b.size - inter;
      if (inter >= 3 && union > 0 && inter / union >= 0.5) {
        hit = true;
        break;
      }
    }
    if (hit) hits.push(topic);
  }
  return hits;
}
