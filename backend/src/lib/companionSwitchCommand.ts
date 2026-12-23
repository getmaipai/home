const WORD = "[A-Za-z][A-Za-z'’-]*";
const NAME = `${WORD}(?: ${WORD})?`;

// COMP-15: only a command frame ("switch to X"), never a question or a sentence that happens to hold a name.
const PATTERNS: RegExp[] = [
  new RegExp(`^(?:let me |please )?talk to (${NAME})$`, "i"),
  new RegExp(`^(?:please )?switch to (${NAME})$`, "i"),
  new RegExp(`^(?:please )?change (?:the |my )?companion to (${NAME})$`, "i"),
  new RegExp(`^(?:please )?use (${NAME}) instead$`, "i"),
  new RegExp(`^put (${NAME}) on$`, "i"),
  new RegExp(`^get me (${NAME})$`, "i")
];

/** Parse a whole-utterance companion switch request, or null when it does not match. */
export function parseCompanionSwitch(text: string): { name: string } | null {
  // Quoted or pasted text (quote marks, several lines) is never a command.
  if (/["“”\n]/.test(text.trim()) || text.trim().endsWith("?")) return null;
  const body = text.trim().replace(/[.!\s]+$/, "");
  if (body === "") return null;

  const withoutPlease = body.replace(/,\s*please$/i, "");
  const candidates = withoutPlease === body ? [body] : [body, withoutPlease];

  for (const candidate of candidates) {
    for (const pattern of PATTERNS) {
      const match = pattern.exec(candidate);
      const group = match?.[1];
      if (!group) continue;
      const name = group.trim();
      if (name === "") continue;
      return { name };
    }
  }
  return null;
}
