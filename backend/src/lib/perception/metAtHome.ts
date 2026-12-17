// PERCEPT-29 (rules I12 and I13): a person met at home. Pure decision logic, library only, no caller yet. Before anything calls this the
// following must be settled: which spec record carries a met-at-home guest, how those prints sync out to robots, how a guest counts as an adult
// rather than a child, and what biometric-law advice the household is given for keeping a stranger's face. Storage is only the injected store;
// pending answers live in the instance's memory and die with it, so a restart drops whatever was mid-ask. Nothing is written before a clear yes.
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
  consentedBy: MetConsenter;
  consentAt: number;
  lastSeenAt: number;
}

export type MetAge = "adult" | "child" | "unsure";

export interface MetConsenter {
  from: "self" | "child" | "parent";
  personId: string;
  verifiedOwnParent?: boolean;
}

export interface MetStore {
  put(entry: MetEntry): void;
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

export type MetReply = "yes" | "no" | "silence" | "unclear";

interface Pending {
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

/** True when this consenter may speak for that age. A child, or an age nobody could read, needs their own verified parent; an adult speaks for
 * themself. */
function mayConsent(age: MetAge, consenter: MetConsenter): boolean {
  if (age === "adult") return consenter.from === "self";
  return consenter.from === "parent" && consenter.verifiedOwnParent === true;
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
  // Mid-ask state lives here and nowhere else: a restart forgets whoever was being asked.
  const pending = new Map<string, Pending>();
  const asked = new Set<string>();

  return {
    /** Open the ask, or null while any gate is closed, the source is not the room, or this name was already answered during this visit. The id
     * handed back is what answer() takes. */
    introduce(input: MetIntroduceInput): string | null {
      const { gates } = input;
      if (!gates.switchOn || !gates.cameraOn || gates.quietHours || gates.dontLearnToday) return null;
      if (input.source !== "room") return null;
      const key = input.name.trim().toLowerCase();
      if (!key || asked.has(key)) return null;
      const id = newMetId();
      pending.set(id, { name: input.name.trim(), embedding: input.embedding, age: input.age });
      return id;
    },

    /** Take the reply. False when the ask is gone, when the reply is not a clear yes, or when the consenter does not cover that age; nothing
     * reaches the store until then. */
    answer(pendingId: string, reply: MetReply, consenter: MetConsenter): boolean {
      const held = pending.get(pendingId);
      if (!held) return false;
      pending.delete(pendingId);
      const key = held.name.toLowerCase();
      asked.add(key);
      if (reply !== "yes") return false;
      if (!mayConsent(held.age, consenter)) return false;
      const at = now();
      store.put({
        id: newMetId(),
        name: held.name,
        subjectKind: "met_at_home",
        embeddingEncrypted: encryptSecret(JSON.stringify(held.embedding)),
        consentedBy: consenter,
        consentAt: at,
        lastSeenAt: at,
      });
      return true;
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

    /** Change the name on one stored entry, keeping its print, consent and times. False when the id is gone. */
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