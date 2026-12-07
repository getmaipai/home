// RUN-FINAL-01: when a turn ran tools but its final answer-only step failed or wrote nothing, code writes
// the reply from this turn's audit rows (`state.outcomes`) instead of a bare failure line: for each succeeded
// search the page titles and sites of its sources, for each failed call the tool id and its fixed failure
// kind. A plain readable list led by one fixed line; never raw error text or detail (RULES.md rule 6: a failed
// tool never fails the answer, and the person's own words about a failure stay fixed wording, not engine text).
import type { ToolExecutionOutcome } from "@/lib/turnContext";

/** The one fixed lead line: says the answer could not be written and that what follows is what was found. */
export const SUMMARY_LEAD_LINE = /*i18n*/ "I could not write my answer just now. Here is what I found:";

/** At most eight entry lines under the lead, whatever the turn's outcomes hold. */
const SUMMARY_LINES_MAX = 8;
/** Titles are cut at 100 characters; urls are only ever shown with their query string stripped. */
const SUMMARY_TITLE_MAX_CHARS = 100;

/** One source line: the page title (or the query-less url when no title came back) and the site. Never a url
 * with a query string: some hosts put the whole search in it, and it is noise next to a title. */
function summarySourceLine(title: string, site: string, url: string): string {
  const bare = url.split("?")[0] ?? "";
  const shown = (title.trim() || bare).slice(0, SUMMARY_TITLE_MAX_CHARS);
  return site ? `- ${shown} (${site})` : `- ${shown}`;
}

/** The code-written reply for a turn whose tools ran but whose final words never arrived, built from the
 * turn's own outcomes in order: succeeded searches contribute their sources' titles and sites, failed calls
 * their tool id and fixed failure kind. Capped at eight entry lines under the fixed lead line. An outcome
 * that succeeded with no sources contributes nothing (a weather lookup's data is not audit rows worth listing). */
export function summaryFromOutcomes(outcomes: readonly ToolExecutionOutcome[]): string {
  const lines: string[] = [];
  for (const outcome of outcomes) {
    if (lines.length >= SUMMARY_LINES_MAX) break;
    if (outcome.status === "succeeded") {
      for (const source of outcome.sources ?? []) {
        if (lines.length >= SUMMARY_LINES_MAX) break;
        lines.push(summarySourceLine(source.title ?? "", source.site ?? "", source.url));
      }
    } else if (outcome.status === "failed") {
      lines.push(`- ${outcome.packageId}: ${outcome.failureKind ?? "other"}`);
    }
  }
  if (lines.length === 0) return SUMMARY_LEAD_LINE;
  return `${SUMMARY_LEAD_LINE}\n${lines.join("\n")}`;
}
