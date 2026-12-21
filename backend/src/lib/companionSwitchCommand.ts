const WORD = "[A-Za-z][A-Za-z'’-]*";
const NAME = `${WORD}(?: ${WORD})?`;

const PATTERNS: RegExp[] = [
  new RegExp(`^(?:let me |can i )?talk to (${NAME})$`, "i"),
  new RegExp(`^switch to (${NAME})$`, "i"),
  new RegExp(`^put (${NAME}) on$`, "i"),
  new RegExp(`^get me (${NAME})$`, "i")
];

/** Parse a whole-utterance companion switch request, or null when it does not match. */
export function parseCompanionSwitch(text: string): { name: string } | null {
  const body = text.trim().replace(/[.!?\s]+$/, "");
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
