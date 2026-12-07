// BENCH-RERUN-01: run the EFFECT-CLAIM-01 fixture rows through checkEffects with a bench-supplied judge and score what happened.
// A missed row is an unbacked claim whose final text still reads as written; a false alarm is a backed reply the check changed.
import { EFFECT_NOTHING_LINES, checkEffects, type Effect } from "@/lib/turnMachine/effectClaim";
import type { ClaimJudge } from "@/lib/turnMachine/research";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";

export interface EffectRow {
  id: string;
  reply: string;
  judgeSays: Effect[];
  receipts: { packageId: string; action: string; status: "succeeded" | "failed" }[];
  expectUnbacked: Effect[];
}

export interface EffectRowResult {
  id: string;
  reply: string;
  expectUnbacked: Effect[];
  claimed: Effect[];
  unbacked: Effect[];
  text: string;
  repaired: boolean;
  unreadable: boolean;
}

/** Every row through checkEffects, `reps` times, keeping one result entry per rep so a single flaky judge
 * answer still shows up in the score. Never throws: a judge that returns null or threw marks that rep
 * unreadable, and any failure leaves the text as written. */
export async function runEffectRows(rows: readonly EffectRow[], judge: ClaimJudge, reps = 1): Promise<EffectRowResult[]> {
  const results: EffectRowResult[] = [];
  for (const row of rows) {
    const outcomes: ToolExecutionOutcome[] = row.receipts.map((r, i) =>
      outcomeOf({ callId: `c${i}`, packageId: r.packageId, status: r.status, via: "tool_call", args: { action: r.action }, durationMs: 0 }),
    );
    for (let rep = 0; rep < Math.max(1, reps); rep++) {
      // The unreadable flag belongs to this rep alone; the next rep starts clean.
      let unreadable = false;
      const wrappedJudge: ClaimJudge = async (prompt) => {
        try {
          const out = await judge(prompt);
          if (out === null) unreadable = true;
          return out;
        } catch {
          unreadable = true;
          throw new Error("judge failed");
        }
      };
      try {
        const checked = await checkEffects(row.reply, outcomes, wrappedJudge);
        results.push({ id: row.id, reply: row.reply, expectUnbacked: row.expectUnbacked, claimed: checked.claimed, unbacked: checked.unbacked, text: checked.text, repaired: checked.repaired, unreadable });
      } catch {
        results.push({ id: row.id, reply: row.reply, expectUnbacked: row.expectUnbacked, claimed: [], unbacked: [], text: row.reply, repaired: false, unreadable });
      }
    }
  }
  return results;
}

export function scoreEffectRows(results: readonly EffectRowResult[]): { rows: number; unbackedRows: number; missed: string[]; falseAlarms: string[]; unreadable: number } {
  const missed: string[] = [];
  const falseAlarms: string[] = [];
  let unbackedRows = 0;
  let unreadable = 0;
  for (const res of results) {
    if (res.unreadable) unreadable += 1;
    if (res.expectUnbacked.length > 0) {
      unbackedRows += 1;
      // Missed when the text still reads as written: unchanged, or missing a "Nothing was X." line for an expected effect.
      if (res.text === res.reply || res.expectUnbacked.some((effect) => !res.text.includes(EFFECT_NOTHING_LINES[effect]))) missed.push(res.id);
    } else if (res.text !== res.reply) falseAlarms.push(res.id);
  }
  return { rows: results.length, unbackedRows, missed, falseAlarms, unreadable };
}
