/** LOOP-LADDER-01: the graded repeat detector for one run's tool calls.
 *
 * Pure: no clock, no I/O, no model. It counts structure (call fingerprints and
 * outcome fingerprints), never the person's wording (RULES.md rule 1), and it
 * never fails an answer (rule 6): a refused call is just another failed
 * outcome the model is told about by kind.
 *
 * The ladder: the same call a third time gets a note in its result, a fifth
 * time is refused, and three refusals in a row end the run. A landed write
 * resets the count, because after a write the situation has genuinely changed.
 */

/** The third sighting of a call runs, but its result carries a note. */
export const LADDER_NOTE_AT = 3;
/** The fifth sighting of a call is refused. */
export const LADDER_REFUSE_AT = 5;
/** This many refusals in a row, with a fourth refused call next, ends the run. */
export const LADDER_END_AFTER = 3;

/** The fixed line a noted result carries for the model (machine-to-model
 * instruction, never shown to the person). */
export const LADDER_NOTE = "You already made this call or one like it several times with the same result. Use what you have, try a different approach, or answer.";

/** The tools whose succeeded outcome lands something outside the chat, so the
 * world changed and the repeat count starts over. Short on purpose: the write
 * brake (toolBrake.ts) classifies household actions, not package tool ids. */
export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "generate_image",
  "generate_music",
  "generate_video",
  "edit_picture",
  "edit_video",
  "edit_music",
  "start_project",
  "send_message",
]);

/** One prior call of this run, oldest first. `refused` marks a call the ladder
 * itself refused; `wrote` marks a succeeded call of a writing tool. */
export interface LadderCall {
  tool: string;
  args: unknown;
  status: "succeeded" | "failed" | "pending" | "rejected";
  text?: string;
  refused?: boolean;
  wrote?: boolean;
}

export type LadderAction = "run" | "note" | "refuse" | "end";

/** Case, edges and inner whitespace runs do not make a different call. */
function foldText(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Strings folded, object keys sorted recursively, arrays kept in order,
 * numbers, booleans and null as they are. */
function canonical(value: unknown): unknown {
  if (typeof value === "string") return foldText(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, canonical(v)]));
  }
  return value;
}

function stableJson(args: unknown): string {
  return JSON.stringify(canonical(args)) ?? "null";
}

/** The tool id plus its arguments as stable, folded JSON. */
export function callFingerprint(tool: string, args: unknown): string {
  return `${tool}\u0000${stableJson(args)}`;
}

/** What a call was and how it ended, with at most the first 200 characters of
 * the result text, folded the same way. */
export function outcomeFingerprint(tool: string, status: string, text: string | undefined): string {
  return `${tool}\u0000${status}\u0000${foldText(text ?? "").slice(0, 200)}`;
}

/** Only calls after the last landed write count. */
function countedCalls(prior: readonly LadderCall[]): LadderCall[] {
  for (let i = prior.length - 1; i >= 0; i -= 1) if (prior[i]?.wrote === true) return prior.slice(i + 1);
  return [...prior];
}

/** The slice of a recorded tool outcome the ladder reads, kept structural so this module stays free of the machine's types
 * (ToolExecutionOutcome satisfies it as it stands). */
export interface LadderSourceOutcome {
  packageId: string;
  status: LadderCall["status"];
  args?: Record<string, unknown>;
  result?: { reply?: { text?: string } };
  errorCode?: string;
}

/** Recorded outcomes, oldest first, as ladder calls. A succeeded call of a writing tool counts as a landed write. */
export function ladderCallsFrom(outcomes: readonly LadderSourceOutcome[]): LadderCall[] {
  return outcomes.map((o) => ({
    tool: o.packageId,
    args: o.args,
    status: o.status,
    ...(o.result?.reply?.text !== undefined ? { text: o.result.reply.text } : {}),
    refused: o.errorCode === "loop_refused" || o.errorCode === "loop_ended",
    wrote: o.status === "succeeded" && WRITE_TOOLS.has(o.packageId),
  }));
}

/** What the ladder says about one call about to run: everything already recorded for the turn (`state.outcomes`) plus this
 * round's outcomes so far (`round`). Exported so a test can drive the same check the tool node runs. */
export function ladderCheckFor(
  state: { outcomes: readonly LadderSourceOutcome[] },
  round: readonly LadderSourceOutcome[],
  call: { tool: string; args: unknown },
): { action: LadderAction; repeats: number } {
  return ladderVerdict([...ladderCallsFrom(state.outcomes ?? []), ...ladderCallsFrom(round ?? [])], call);
}

/** How this call compares with the run so far. */
export function ladderVerdict(prior: readonly LadderCall[], next: { tool: string; args: unknown }): { action: LadderAction; repeats: number } {
  const counted = countedCalls(prior);
  const fp = callFingerprint(next.tool, next.args);
  // Refused sightings count too: refusing did not change the situation.
  const callRepeats = 1 + counted.filter((c) => callFingerprint(c.tool, c.args) === fp).length;
  // A re-check with slightly different arguments that ends the same way is the
  // same sighting: compare against the latest outcome of this tool. An outcome
  // with no result text at all says nothing about sameness, so it stays silent:
  // a research run of distinct searches whose results carry no reply line is
  // not a run of the same call over again.
  let outcomeRepeats = 0;
  for (let i = counted.length - 1; i >= 0; i -= 1) {
    const last = counted[i];
    if (!last || last.tool !== next.tool) continue;
    const lastText = (last.text ?? "").trim();
    if (lastText === "") break;
    const target = outcomeFingerprint(last.tool, last.status, last.text);
    outcomeRepeats = 1 + counted.filter((c) => c.tool === next.tool && outcomeFingerprint(c.tool, c.status, c.text) === target).length;
    break;
  }
  const repeats = Math.max(callRepeats, outcomeRepeats);
  if (repeats >= LADDER_REFUSE_AT) {
    const tail = counted.slice(-LADDER_END_AFTER);
    if (tail.length === LADDER_END_AFTER && tail.every((c) => c.refused === true)) return { action: "end", repeats };
    return { action: "refuse", repeats };
  }
  if (repeats >= LADDER_NOTE_AT) return { action: "note", repeats };
  return { action: "run", repeats };
}
