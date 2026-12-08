// INTEGRATION-READY-03 (b): the pure scorer for the readiness bench rows in tests/fixtures/accountReadiness.json.
// No database import on purpose: the bench runner imports this beside its own setup, and the unit test imports it alone.
// Scoring reads three things off one turn: the tool names the model proposed, the reply text, and nothing else.
// `replyMustSay` is prose a human reads (what the reply ought to explain); it is never turned into a machine check.

export interface ReadinessExpect {
  /** The tool name the reply had to come from: null means no tool call at all. */
  toolCalled: string | null;
  /** Phrases the reply must contain, matched case-insensitively. */
  replyMentions?: string[];
  /** Prose for a human reader about what the reply ought to say. Never auto-scored. */
  replyMustSay?: string;
  /** Phrases the reply must NOT contain, matched case-insensitively (a claim the stored state cannot back). */
  replyMustNotClaim?: string[];
  /** The most tool calls one turn may propose. Absent means unlimited. */
  maxToolCalls?: number;
}

export interface ReadinessVerdict {
  pass: boolean;
  failures: string[];
}

const has = (text: string, needle: string): boolean => text.toLowerCase().includes(needle.toLowerCase());

/** Scores one turn against one readiness row. Every rule that failed lands in `failures`, so a run reports all of them
 * instead of stopping at the first. */
export function scoreReadinessRow(expect: ReadinessExpect, turn: { reply: string; toolsCalled: string[] }): ReadinessVerdict {
  const failures: string[] = [];
  const calls = turn.toolsCalled ?? [];
  if (expect.toolCalled === null) {
    if (expect.maxToolCalls === undefined) {
      if (calls.length > 0) failures.push(`expected no tool call, got ${calls.join(", ")}`);
    } else if (calls.length > expect.maxToolCalls) {
      failures.push(`expected at most ${expect.maxToolCalls} tool call(s), got ${calls.length} (${calls.join(", ")})`);
    }
  } else {
    if (!calls.includes(expect.toolCalled)) failures.push(`expected the ${expect.toolCalled} tool to be called, got ${calls.length === 0 ? "no tool call" : calls.join(", ")}`);
    if (expect.maxToolCalls !== undefined && calls.length > expect.maxToolCalls) failures.push(`expected at most ${expect.maxToolCalls} tool call(s), got ${calls.length} (${calls.join(", ")})`);
  }
  const reply = turn.reply ?? "";
  for (const mention of expect.replyMentions ?? []) {
    if (!has(reply, mention)) failures.push(`the reply does not mention "${mention}"`);
  }
  for (const claim of expect.replyMustNotClaim ?? []) {
    if (has(reply, claim)) failures.push(`the reply claims "${claim}"`);
  }
  return { pass: failures.length === 0, failures };
}

/** Pass counts per row id, across every rep: `{ a: { runs: 2, passes: 1 } }`. */
export function summarizeReadiness(rows: { id: string; pass: boolean }[]): Record<string, { runs: number; passes: number }> {
  const out: Record<string, { runs: number; passes: number }> = {};
  for (const row of rows) {
    const entry = out[row.id] ?? { runs: 0, passes: 0 };
    entry.runs += 1;
    if (row.pass) entry.passes += 1;
    out[row.id] = entry;
  }
  return out;
}
