// HUM-SMILE-01: what the hub's face pass costs per picture, so turning appearance guesses on by default has a number behind it.
// Counts and milliseconds only: no picture, no name, no device id. One log line per batch of passes.
const BATCH = 20;
const samples: number[] = [];

export function summarizeFaceMs(ms: readonly number[]): { count: number; meanMs: number; p95Ms: number } {
  const sorted = [...ms].sort((a, b) => a - b);
  const mean = sorted.length ? sorted.reduce((sum, n) => sum + n, 0) / sorted.length : 0;
  return { count: sorted.length, meanMs: Math.round(mean), p95Ms: sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!) : 0 };
}

/** Time one face pass (mask, detect, match, guess). The result passes through; a throw is rethrown after it is counted. */
export async function timeFacePass<T>(run: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try { return await run(); }
  finally {
    samples.push(performance.now() - started);
    if (samples.length >= BATCH) {
      const { count, meanMs, p95Ms } = summarizeFaceMs(samples.splice(0));
      console.info(`[face-pass] count=${count} mean_ms=${meanMs} p95_ms=${p95Ms}`);
    }
  }
}

export function __resetFaceTimingForTests(): void { samples.length = 0; }
