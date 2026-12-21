export interface InterruptResult {
  expected: boolean;
  got: boolean;
}

export interface InterruptScore {
  total: number;
  right: number;
  falseInterrupts: number;
  missed: number;
  score: number;
}

/**
 * Scores how well a set of interrupt expectations matched reality.
 * Wrong interruptions cost double: each false interrupt subtracts two points.
 */
export function interruptScore(results: readonly InterruptResult[]): InterruptScore {
  const total = results.length;
  let right = 0;
  let falseInterrupts = 0;
  let missed = 0;

  for (const result of results) {
    if (result.expected === result.got) {
      right += 1;
    }
    if (!result.expected && result.got) {
      falseInterrupts += 1;
    }
    if (result.expected && !result.got) {
      missed += 1;
    }
  }

  const score = total === 0 ? 0 : Math.max(0, total - 2 * falseInterrupts - missed) / total;

  return { total, right, falseInterrupts, missed, score };
}