/** ACCT-TAINT-01: the two taint bits a run carries from its context.
 * untrusted: the context holds attacker-writable data (a search result,
 * a page, or a mail/calendar read result, which comes back with source
 * "account"). private: the context holds the person's own data (an
 * "account" read result), so a web search after it always asks. */
export interface RunTaint {
  untrusted: boolean;
  private: boolean;
}

/** ACCT-TAINT-02: `stored` (optional) are the bits already on the conversation
 * record. The result ORs them in, so a caller always sees the combined taint:
 * what this context holds plus what this chat has ever held. */
export function runTaint(context: readonly { source: string }[], stored?: RunTaint): RunTaint {
  let untrusted = stored?.untrusted ?? false;
  let private_ = stored?.private ?? false;
  for (const item of context) {
    if (item.source === "search_result" || item.source === "page" || item.source === "account" || item.source === "media_words") untrusted = true;
    // HUM-97: words from the room are attacker-writable and private: no write runs on them, and a web search after them asks.
    if (item.source === "account" || item.source === "media_words") private_ = true;
  }
  return { untrusted, private: private_ };
}
