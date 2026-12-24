/** How long a picture's background cutout takes, by picture size, and what phase one is in right now.
 * The upload is one request, so the page asks `cutoutProgress` while it waits. Memory only: a restart starts again from the default. */
export type CutoutBucket = "small" | "medium" | "large";
export type CutoutPhase = "cutting" | "waiting";
export type CutoutProgress = { active: false } | { active: true; phase: CutoutPhase; estimate_seconds: number };
export const CUTOUT_DEFAULT_SECONDS = 8;
const KEEP = 9, MIN_SAMPLES = 3;
const recent: Record<CutoutBucket, number[]> = { small: [], medium: [], large: [] };
const running = new Map<string, { count: number; phase: CutoutPhase; bucket: CutoutBucket }>();

export function cutoutBucket(longSide: number): CutoutBucket { return longSide <= 768 ? "small" : longSide <= 1536 ? "medium" : "large"; }
export function recordCutoutMs(bucket: CutoutBucket, ms: number): void {
  if (!Number.isFinite(ms) || ms <= 0) return;
  recent[bucket].push(ms); if (recent[bucket].length > KEEP) recent[bucket].shift();
}
export function cutoutEstimateSeconds(bucket: CutoutBucket): number {
  // Until three have been measured, the 8 s default fills the gaps, so one cutout the Stack happened to hold up for a minute does not become the promise for the next.
  const list = [...recent[bucket]]; while (list.length < MIN_SAMPLES) list.push(CUTOUT_DEFAULT_SECONDS * 1000);
  list.sort((a, b) => a - b);
  const mid = list.length >> 1, median = list.length % 2 ? list[mid]! : (list[mid - 1]! + list[mid]!) / 2;
  return Math.max(1, Math.ceil(median / 1000 - 1e-9));
}
export function cutoutProgress(companionId: string): CutoutProgress {
  const entry = running.get(companionId);
  return entry ? { active: true, phase: entry.phase, estimate_seconds: cutoutEstimateSeconds(entry.bucket) } : { active: false };
}
/** Marks a cutout as running for this companion; `end(true)` records its length for the estimate of that size. */
export function beginCutoutProgress(companionId: string, longSide: number, now: () => number = Date.now): { phase(next: CutoutPhase): void; end(ok?: boolean, ms?: number): void } {
  const bucket = cutoutBucket(longSide), started = now();
  // Time spent waiting (queued, or frozen by the Stack for another job) is left out of what the estimate learns: the estimate says how long the cutting itself takes, and the waiting line is shown on its own.
  let waitedMs = 0, since = started, current: CutoutPhase = "cutting";
  const settle = () => { const at = now(); if (current === "waiting") waitedMs += at - since; since = at; };
  const entry = running.get(companionId) ?? { count: 0, phase: "cutting" as CutoutPhase, bucket };
  entry.count += 1; entry.phase = "cutting"; entry.bucket = bucket; running.set(companionId, entry);
  let ended = false;
  return {
    phase(next) { if (ended) return; settle(); current = next; entry.phase = next; },
    end(ok = false, ms) {
      if (ended) return; ended = true;
      settle();
      if (ok) recordCutoutMs(bucket, ms ?? now() - started - waitedMs);
      entry.count -= 1; if (entry.count <= 0) running.delete(companionId);
    },
  };
}
export function __resetCutoutTimingForTests(): void { for (const key of Object.keys(recent) as CutoutBucket[]) recent[key] = []; running.clear(); }
