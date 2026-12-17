// PERCEPT-29 (rules I12 and I13): a person met at home. Pure decision logic over an injected store, so nothing here touches a table, a file or
// the network. A line that names somebody is kept on the spot: no ask, no reply to wait for (rule I12), while the household switch, the room
// source and the gates still decide whether anything is stored at all. Storage is only the injected store, so a caller owns durability.
import { randomSuffix } from "@/lib/id";
import { encryptSecret, decryptSecret } from "@/lib/secrets";

/** A year of not being seen, after which a met-at-home entry expires on the next recognition pass. */
export const MET_EXPIRY_MS = 365 * 24 * 60 * 60 * 1000;

/** Cosine similarity at or above which a live vector counts as someone already met at home. Unmeasured: picked to match lib/thingMemory.ts's
 * scale without its strictness, since a face embedding here has no model fingerprint to compare against. */
const MET_MATCH_THRESHOLD = 0.6;

export interface MetEntry {
  id: string;
  name: string;
  subjectKind: "met_at_home";
  embeddingEncrypted: string;
  lastSeenAt: number;
}

export type MetAge = "adult" | "child" | "unsure";

export interface MetStore {
  /** Store one entry under its own id and hand that id back, so a caller can act on what it just stored. */
  put(entry: MetEntry): string;
  all(): MetEntry[];
  remove(id: string): void;
}

export interface MetGates {
  switchOn: boolean;
  cameraOn: boolean;
  quietHours: boolean;
  dontLearnToday: boolean;
}

export interface MetIntroduceInput {
  gates: MetGates;
  source: string;
  name: string;
  embedding: number[];
  age: MetAge;
}

function newMetId(): string {
  return `met-${randomSuffix(10)}`;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function decodeEmbedding(value: string): number[] | null {
  try {
    const parsed = JSON.parse(decryptSecret(value)) as unknown;
    return Array.isArray(parsed) ? (parsed as number[]) : null;
  } catch {
    return null;
  }
}

/** Drop entries unseen for longer than MET_EXPIRY_MS, then pick the stored entry whose print is closest to this vector at or above the match
 * threshold, or null when none qualifies. Shared by recognize() and the naming layer's lookups. */
function bestMatch(store: MetStore, embedding: number[], at: number): MetEntry | null {
  for (const entry of store.all()) {
    if (at - entry.lastSeenAt > MET_EXPIRY_MS) store.remove(entry.id);
  }
  let best: { entry: MetEntry; score: number } | null = null;
  for (const entry of store.all()) {
    const stored = decodeEmbedding(entry.embeddingEncrypted);
    if (!stored || stored.length !== embedding.length) continue;
    const score = cosine(embedding, stored);
    if (score >= MET_MATCH_THRESHOLD && (best === null || score > best.score)) best = { entry, score };
  }
  return best ? best.entry : null;
}

export function createMetAtHome(store: MetStore, now: () => number) {
  return {
    /** Store the name now, and hand back its id. Null while any gate is closed, when the source is not the room, or when the name is empty. */
    introduce(input: MetIntroduceInput): string | null {
      const { gates } = input;
      if (!gates.switchOn || !gates.cameraOn || gates.quietHours || gates.dontLearnToday) return null;
      if (input.source !== "room") return null;
      const name = input.name.trim();
      if (!name) return null;
      const at = now();
      return store.put({
        id: newMetId(),
        name,
        subjectKind: "met_at_home",
        embeddingEncrypted: encryptSecret(JSON.stringify(input.embedding)),
        lastSeenAt: at,
      });
    },

    /** The name a live vector belongs to, or null. Entries unseen for longer than MET_EXPIRY_MS are dropped first, and a match moves lastSeenAt
     * forward. */
    recognize(embedding: number[]): { name: string } | null {
      const at = now();
      const best = bestMatch(store, embedding, at);
      if (!best) return null;
      const updated: MetEntry = { ...best, lastSeenAt: at };
      store.put(updated);
      return { name: updated.name };
    },

    /** The stored entry a live vector belongs to, or null. Same expiry and match rules as recognize(), but hands back the whole entry so a caller
     * can act on its id, and leaves lastSeenAt alone. */
    match(embedding: number[]): MetEntry | null {
      return bestMatch(store, embedding, now());
    },

    /** Change the name on one stored entry, keeping its print and times. False when the id is gone. */
    rename(id: string, name: string): boolean {
      const entry = store.all().find((e) => e.id === id);
      if (!entry) return false;
      store.put({ ...entry, name: name.trim() });
      return true;
    },

    /** Drop one stored entry by id. Returns whether anything went away. */
    drop(id: string): boolean {
      const entry = store.all().find((e) => e.id === id);
      if (!entry) return false;
      store.remove(id);
      return true;
    },

    /** Everyone currently kept, oldest first by the order they were stored. */
    list(): MetEntry[] {
      return store.all();
    },

    /** Drop everyone kept under that name, however it was capitalized. Returns how many went away. */
    forget(name: string): number {
      const key = name.trim().toLowerCase();
      const gone = store.all().filter((entry) => entry.name.trim().toLowerCase() === key);
      for (const entry of gone) store.remove(entry.id);
      return gone.length;
    },
  };
}