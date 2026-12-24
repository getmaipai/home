import { createHash } from "node:crypto";
/** The cutout of exactly the same bytes, for the same person, kept in memory for ten minutes (the last four): a photo sent again after a refused check, or twice at once, does not wait for the Stack twice. The checks on the sent and the kept picture still run on every upload; this only skips the repeated background removal. */
const TTL_MS = 10 * 60_000, KEEP = 4;
const kept = new Map<string, { at: number; png: Promise<Uint8Array> }>();
export async function cachedCutout(personId: string, bytes: Uint8Array, run: () => Promise<Uint8Array>, now: () => number = Date.now): Promise<Uint8Array> {
  const key = `${personId}:${createHash("sha256").update(bytes).digest("hex")}`, at = now();
  for (const [k, v] of kept) if (at - v.at > TTL_MS) kept.delete(k);
  let entry = kept.get(key);
  if (!entry) {
    const png = run();
    entry = { at, png }; kept.set(key, entry);
    png.catch(() => { if (kept.get(key) === entry) kept.delete(key); });
    while (kept.size > KEEP) kept.delete(kept.keys().next().value as string);
  }
  return new Uint8Array(await entry.png);
}

/** The Stack job of a cutout whose wait ran out while it was still in line, for the same person and bytes. A retry polls this job instead of submitting a second one. */
const pendingJobs = new Map<string, { at: number; job: string }>();
const keyOf = (personId: string, bytes: Uint8Array) => `${personId}:${createHash("sha256").update(bytes).digest("hex")}`;
export function rememberCutoutJob(personId: string, bytes: Uint8Array, job: string, now: () => number = Date.now): void { pendingJobs.set(keyOf(personId, bytes), { at: now(), job }); while (pendingJobs.size > KEEP) pendingJobs.delete(pendingJobs.keys().next().value as string); }
export function waitingCutoutJob(personId: string, bytes: Uint8Array, now: () => number = Date.now): string | undefined {
  const key = keyOf(personId, bytes), entry = pendingJobs.get(key);
  if (!entry) return undefined;
  if (now() - entry.at > TTL_MS) { pendingJobs.delete(key); return undefined; }
  return entry.job;
}
export function forgetCutoutJob(personId: string, bytes: Uint8Array): void { pendingJobs.delete(keyOf(personId, bytes)); }
export function __resetCutoutCacheForTests(): void { kept.clear(); pendingJobs.clear(); }
