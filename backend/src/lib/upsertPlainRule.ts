export type WrittenRule = { action: string; decision: "allow" | "ask" | "block"; words: string };

export function upsertPlainRule(
  rules: readonly WrittenRule[],
  action: string,
  decision: WrittenRule["decision"],
  words: string,
): WrittenRule[] {
  const trimmedWords = words.trim();
  if (!action || !trimmedWords) return [...rules];

  const index = rules.findIndex((rule) => rule.action === action);
  if (index === -1) return [...rules, { action, decision, words: trimmedWords }];

  const next = [...rules];
  next[index] = { action, decision, words: trimmedWords };
  return next;
}