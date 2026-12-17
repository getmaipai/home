// PERCEPT-18: know it once. Unchanged picture first, then recall by fingerprint, and only then the costly checks.
export const KNOW_ONCE_TTL_MS = 5 * 60 * 1000;

const MAX_ENTRIES_PER_SOURCE = 32;

export interface KnowOnceDeps<T> {
  fingerprint(bytes: Uint8Array): Promise<Float32Array>;
  recall(vector: Float32Array): Promise<T | null>;
  costly(bytes: Uint8Array): Promise<T>;
}

interface Entry<T> {
  hash: string;
  answer: T;
  at: number;
}

const entriesBySource = new Map<string, Entry<unknown>[]>();

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function remember(source: string, entry: Entry<unknown>): void {
  const list = entriesBySource.get(source) ?? [];
  list.push(entry);
  while (list.length > MAX_ENTRIES_PER_SOURCE) list.shift();
  entriesBySource.set(source, list);
}

function fresh(source: string, now: number): Entry<unknown>[] {
  const list = entriesBySource.get(source) ?? [];
  const kept = list.filter((entry) => now - entry.at < KNOW_ONCE_TTL_MS);
  if (kept.length !== list.length) entriesBySource.set(source, kept);
  return kept;
}

export async function knowOnce<T>(
  source: string,
  bytes: Uint8Array,
  deps: KnowOnceDeps<T>,
  now: number = Date.now(),
): Promise<{ answer: T; from: "unchanged" | "recall" | "costly" }> {
  const candidates = fresh(source, now);
  const hash = await sha256Hex(bytes);
  const hit = candidates.find((entry) => entry.hash === hash);
  if (hit) return { answer: hit.answer as T, from: "unchanged" };

  let vector: Float32Array | null = null;
  try {
    vector = await deps.fingerprint(bytes);
  } catch {
    vector = null;
  }

  if (vector) {
    try {
      const recalled = await deps.recall(vector);
      if (recalled !== null && recalled !== undefined) {
        remember(source, { hash, answer: recalled, at: now });
        return { answer: recalled, from: "recall" };
      }
    } catch {
      // carry on to the costly checks
    }
  }

  const answer = await deps.costly(bytes);
  remember(source, { hash, answer, at: now });
  return { answer, from: "costly" };
}

/** Drop what one source has answered, once something was taught that could change the answer. */
export function forgetKnown(prefix: string): void {
  for (const source of entriesBySource.keys()) if (source.startsWith(prefix)) entriesBySource.delete(source);
}

export function __resetKnowOnceForTests(): void {
  entriesBySource.clear();
}