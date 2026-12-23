// MEM-01: a stored fact carries the person's own words as its evidence.
// One definition of "the quote is in the message" for the judge and the
// tool write. Whitespace and case are the only normalization; nothing is
// rewritten and a quote is never invented.

export const EVIDENCE_MAX_CHARS = 300;

const normalize = (text: string): string => text.toLocaleLowerCase().replace(/\s+/g, " ").trim();

/** True when the quote is a verbatim substring of the person's own message
 * (whitespace and case ignored), non-empty and within the cap. */
export function quoteIsInMessage(quote: string, personMessage: string): boolean {
  if (!quote.trim() || quote.length > EVIDENCE_MAX_CHARS) return false;
  const needle = normalize(quote);
  return needle.length > 0 && normalize(personMessage).includes(needle);
}

/** Evidence for a tool write: the person's request text, trimmed and capped. */
export function toolWriteEvidence(requestText: string | null | undefined): string | null {
  const text = (requestText ?? "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, EVIDENCE_MAX_CHARS) : null;
}
