/** CHAT-21: a conservative check for an assistant reply that ends by asking a plain yes/no confirmation or offering an action.
 * Only English openers count; any other language gets no chips (the person just types). Returns the question sentence, or null. */
const OPENERS = /^(?:do you want(?: me)? to|shall i|should i|want me to|would you like me to|is that ok(?:ay)?|can i)\b/i;

export function quickReplyQuestion(text: string): string | null {
  const trimmed = text.trim().replace(/^[*_~`>\s]+|[*_~`\s]+$/g, "");
  if (!trimmed.endsWith("?")) return null;
  const body = trimmed.slice(0, -1);
  // The last sentence starts after the last sentence end or line break before the final question mark.
  const start = Math.max(body.lastIndexOf("\n"), ...[...body.matchAll(/[.!?](?=\s)/g)].map((match) => match.index ?? -1)) + 1;
  const question = trimmed.slice(start).replace(/^[*_~`>\s]+/, "");
  if (!OPENERS.test(question) || /[?]/.test(question.slice(0, -1))) return null;
  // An "or" makes it a choice, not a yes or no.
  if (/\bor\b/i.test(question)) return null;
  return question;
}
