// PERCEPT-24: the investigate loop. Library only, not registered as a chat tool; the caller supplies the age gates.
// Design: docs/design/investigate-and-identify-2026-12-16.md section 6. Checks run cheapest first, evidence stays in
// memory, and the loop stops when a guess reaches 0.8 confidence, at 6 passes, or at 45 seconds. Search is one more
// pass, last, only when not sure and only when maySearch() allows it. A guess that mayName refuses is never returned.

import { buildOutboundQuery, type Evidence } from "@/lib/perception/outboundWords";

export type Check = {
  name: string;
  cost: number;
  run(evidence: Evidence[]): Promise<{ guess?: string; confidence?: number; evidence?: Evidence[] }>;
};

export type InvestigateDeps = {
  checks: Check[];
  now(): number;
  maySearch(): boolean;
  mayName(guess: string): boolean;
  search?(query: string): Promise<{ guess: string; confidence: number } | null>;
};

const CONFIDENT = 0.8;
const MAX_PASSES = 6;
const BUDGET_MS = 45_000;

/** Runs one piece of work, cut off after `ms`, and always clears its timer. */
async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("ran past the time left")), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

export async function investigate(deps: InvestigateDeps): Promise<{
  answer: string | null;
  sure: boolean;
  confidence: number;
  failed: string[];
  withheld: boolean;
  passes: number;
}> {
  const startedAt = deps.now();
  const deadline = startedAt + BUDGET_MS;
  const failed: string[] = [];
  const evidence: Evidence[] = [];
  let best: { guess: string; confidence: number } | null = null;
  let sure = false;
  let withheld = false;
  let passes = 0;

  const ordered = [...deps.checks].sort((a, b) => a.cost - b.cost);

  for (const check of ordered) {
    if (passes >= MAX_PASSES) break;
    const left = deadline - deps.now();
    if (left <= 0) break;
    passes += 1;
    try {
      const result = await within(check.run(evidence), left);
      if (result.evidence) evidence.push(...result.evidence);
      if (typeof result.guess === "string" && result.guess.length > 0) {
        const confidence = typeof result.confidence === "number" ? result.confidence : 0;
        if (!best || confidence > best.confidence) best = { guess: result.guess, confidence };
      }
    } catch {
      failed.push(check.name);
    }
    if (best && best.confidence >= CONFIDENT) {
      sure = true;
      break;
    }
  }

  // Search is one more pass and lives inside the same two limits.
  const left = deadline - deps.now();
  if (!sure && passes < MAX_PASSES && left > 0 && deps.search && deps.maySearch()) {
    const query = buildOutboundQuery(evidence);
    if (query !== null) {
      passes += 1;
      try {
        const found = await within(deps.search(query), left);
        if (found && (!best || found.confidence > best.confidence)) best = found;
        if (best && best.confidence >= CONFIDENT) sure = true;
      } catch {
        failed.push("search");
      }
    }
  }

  if (best && !deps.mayName(best.guess)) {
    withheld = true;
    best = null;
    sure = false;
  }

  return {
    answer: best ? best.guess : null,
    sure,
    confidence: best ? best.confidence : 0,
    failed,
    withheld,
    passes,
  };
}