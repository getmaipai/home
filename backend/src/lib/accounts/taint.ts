/** ACCT-TAINT-01: the two taint bits a run carries from its context.
 * untrusted: the context holds attacker-writable data (a search result,
 * a page, or a mail/calendar read result, which comes back with source
 * "account"). private: the context holds the person's own data (an
 * "account" read result), so a web search after it always asks. */
export interface RunTaint {
  untrusted: boolean;
  private: boolean;
}

export function runTaint(context: readonly { source: string }[]): RunTaint {
  let untrusted = false;
  let private_ = false;
  for (const item of context) {
    if (item.source === "search_result" || item.source === "page" || item.source === "account") untrusted = true;
    if (item.source === "account") private_ = true;
  }
  return { untrusted, private: private_ };
}
