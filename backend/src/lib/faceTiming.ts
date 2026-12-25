// HUM-SMILE-01: what the hub's face pass costs per picture, so turning appearance guesses on by default has a number behind it.
// Counts and milliseconds only: no picture, no name, no device id. One log line per batch of passes.
const BATCH = 20;
const samples: number[] = [];

export function summarizeFaceMs(ms: readonly number[]): { count: number; meanMs: number; p95Ms: number } {
  const sorted = [...ms].sort((a, b) => a - b);
  const mean = sorted.length ? sorted.reduce((sum, n) => sum + n, 0) / sorted.length : 0;
  return { count: sorted.length, meanMs: Math.round(mean), p95Ms: sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!) : 0 };
}

/** Record how long one face pass took, in milliseconds. This is the only thing the module receives: a number. No picture, no
 * embedding, no name, no person id and no result ever reaches it, and its only output is the log line below. */
export function noteFacePassMs(ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  samples.push(ms);
  if (samples.length >= BATCH) {
    const { count, meanMs, p95Ms } = summarizeFaceMs(samples.splice(0));
    console.info(`[face-pass] count=${count} mean_ms=${meanMs} p95_ms=${p95Ms}`);
  }
}

export function __resetFaceTimingForTests(): void { samples.length = 0; }
