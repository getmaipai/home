// RESEARCH-AUTO-01 (escalation): the interim uncovered check for a promoted deep turn. When a turn the
// depth argument promoted (never a picked Thinking or Max turn) finishes its last Thinking round with a
// new source and time left, this asks the stage 4 analysis what parts of the question the notes so far do
// not cover; a non-empty answer lets the machine grow the turn to the Max rounds. It reuses the model
// node's own stage 3/4 steps (notes wait, ledger filter, analysis) on the notes gathered so far, and never
// touches model.ts's final analysis. Any error or missing analysis reads as "nothing uncovered": a failed
// check never fails the turn, it just skips the escalation.
import { settledNotes } from "./pageNotes";
import { analyse, filterFindings, partsFor, researchQuestion } from "./researchPipeline";
import { markResearch, researchCutAt, researchPastCut } from "./research";
import { searchEvidenceMaxChars } from "@/lib/composer";
import type { TurnState } from "./contract";

/** How long the interim check waits for page notes still being written (shorter than the writing round's wait). */
const INTERIM_NOTES_WAIT_MS = 4_000;

/** What the notes gathered so far leave uncovered, per the stage 4 analysis; [] when there is nothing to
 * analyse, the clock has run past the research cut, or anything fails. */
export async function interimUncovered(state: TurnState, signal?: AbortSignal): Promise<string[]> {
  try {
    if (!state.researchBudget || state.researchBudget.notes.size === 0) return [];
    if (researchPastCut(state)) return [];
    // The notes wait is short and never runs past the research cut (the same cap model.ts's stage 3 respects).
    const cut = researchCutAt(state);
    const wait = Math.min(INTERIM_NOTES_WAIT_MS, Math.max(0, (cut ?? Date.now() + INTERIM_NOTES_WAIT_MS) - Date.now()));
    markResearch(state, "interim analysis notes wait start");
    const notes = await settledNotes(state.researchBudget.notes, wait);
    markResearch(state, "interim analysis notes wait end");
    if (notes.length === 0) return [];
    const numberOf = new Map<string, number>();
    state.outcomes.flatMap((o) => o.sources ?? []).forEach((source, index) => { if (!numberOf.has(source.url)) numberOf.set(source.url, index + 1); });
    const findings = filterFindings(notes, numberOf, searchEvidenceMaxChars(state.budget.context_tokens));
    if (findings.ledger.notes === 0) return [];
    const brief = state.researchBrief ?? null;
    const rq = researchQuestion(state.messages, state.utterance);
    const parts = partsFor(brief, state.researchPlan, `${rq} ${state.entityAnchor?.text ?? ""}`);
    markResearch(state, "interim analysis start");
    const analysis = await analyse(brief, rq, findings, new Set([...numberOf.values()]), state.answerStyle!, signal, "", parts, (what) => markResearch(state, `interim: ${what}`));
    markResearch(state, `interim analysis end (${analysis ? `${analysis.uncovered.length} of ${parts.length} parts uncovered` : "none"})`);
    return analysis?.uncovered ?? [];
  } catch {
    return [];
  }
}
