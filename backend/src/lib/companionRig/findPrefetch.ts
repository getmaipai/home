// The mouth-and-eye lookup of a picture that is still being checked, started early so its answer is ready when the picture is.
//
// Only the START TIME moves: the lookup is the same function on the same bytes that find-inputs runs. The answer is held in this
// process's memory, keyed by the companion and the SHA-256 of the exact bytes, and the only reader is find-inputs, which applies its own
// age and surface gates first and needs a STORED picture whose bytes hash to the key (a picture is stored only after both art checks
// said ok). A refusal, a failed lookup, a cancelled upload or 60 seconds drops it; it is never written to a file, a record or a response.
// Two namespaces: "find" (the answer find-inputs gives for the kept cutout) and "gate" (the face-tools answer for the pack's head crop of
// that cutout, which the quick-preview job's own face gate would otherwise ask the Stack for again). A "gate" answer is used once, and only
// when the job's crop hashes to the key.
import { createHash } from "node:crypto";

/** How long a held answer may live if nothing reads or drops it (the quick preview starts seconds after the upload). */
export const FIND_PREFETCH_TTL_MS = 60_000;

interface Held { promise: Promise<unknown>; until: number; controller: AbortController }
const held = new Map<string, Held>();

export type PrefetchKind = "find" | "gate";
const keyOf = (kind: PrefetchKind, companionId: string, bytes: Uint8Array): string => `${kind}:${companionId}:${createHash("sha256").update(bytes).digest("hex")}`;
function sweep(): void { const at = Date.now(); for (const [key, row] of held) if (row.until < at) { row.controller.abort(); held.delete(key); } }

/** Start the lookup for these exact bytes unless one is already held. A failure drops the entry, so the reader falls back to a fresh lookup. */
export function startFindPrefetch<T>(companionId: string, bytes: Uint8Array, run: (signal: AbortSignal) => Promise<T>, kind: PrefetchKind = "find"): void {
  sweep();
  const key = keyOf(kind, companionId, bytes);
  if (held.has(key)) return;
  const controller = new AbortController(), promise = run(controller.signal);
  const row: Held = { promise, until: Date.now() + FIND_PREFETCH_TTL_MS, controller };
  held.set(key, row);
  promise.catch(() => { if (held.get(key) === row) held.delete(key); });
}
/** The held lookup for exactly these bytes, or null. */
export function heldFindPrefetch<T>(companionId: string, bytes: Uint8Array, kind: PrefetchKind = "find"): Promise<T> | null {
  sweep();
  return (held.get(keyOf(kind, companionId, bytes))?.promise as Promise<T> | undefined) ?? null;
}
/** The held lookup, handed over once: it is gone afterwards. */
export function takeFindPrefetch<T>(companionId: string, bytes: Uint8Array, kind: PrefetchKind): Promise<T> | null {
  const promise = heldFindPrefetch<T>(companionId, bytes, kind);
  if (promise) held.delete(keyOf(kind, companionId, bytes));
  return promise;
}
/** Drop it and stop the lookup (a refused or failed upload). */
export function dropFindPrefetch(companionId: string, bytes: Uint8Array, kind: PrefetchKind = "find"): void {
  const key = keyOf(kind, companionId, bytes), row = held.get(key);
  if (!row) return;
  held.delete(key); row.controller.abort();
}
/** Every early lookup of this companion, both namespaces: a refused or failed upload leaves none behind. */
export function dropAllFindPrefetch(companionId: string): void {
  for (const [key, row] of held) if (key.split(":")[1] === companionId) { held.delete(key); row.controller.abort(); }
}
export function __clearFindPrefetchForTests(): void { for (const row of held.values()) row.controller.abort(); held.clear(); }
export function __findPrefetchCountForTests(): number { return held.size; }
