export type PlainRule = { action: string; decision: "allow" | "ask" | "block" };

const rank: Record<PlainRule["decision"], number> = { allow: 0, ask: 1, block: 2 };

export function strictestRule(
  rules: readonly PlainRule[],
  action: string,
  opts: { mustAsk?: boolean } = {},
): "allow" | "ask" | "block" | null {
  const matching = rules.filter((rule) => rule.action === action);
  if (opts.mustAsk) {
    return matching.some((rule) => rule.decision === "block") ? "block" : "ask";
  }
  if (matching.length === 0) return null;
  return matching.reduce<PlainRule["decision"]>((best, rule) => (rank[rule.decision] > rank[best] ? rule.decision : best), "allow");
}

export function plainRuleDecision(rules: readonly PlainRule[], action: string, opts: { mustAsk?: boolean; role?: string } = {}): "allow" | "ask" | "block" | null {
  const matching = rules.filter((rule) => rule.action === action);
  if (matching.some((rule) => rule.decision === "block")) return "block";
  if (opts.mustAsk) return matching.length ? "ask" : "ask";
  if (!matching.length) return null;
  return matching.some((rule) => rule.decision === "ask") ? "ask" : "allow";
}

/** Small, conservative parser for the settings-by-chat sentence. Unreadable wording never implies allow. */
export function parsePlainRule(sentence: string): { action: string; decision: PlainRule["decision"] } | null {
  const text = sentence.trim().toLowerCase();
  if (!text) return null;
  const decision: PlainRule["decision"] = /\bnever|don't|do not|block|stop me\b/.test(text) ? "block" : /\bask|check with me|before (?:you )?(?:buy|purchase|send|delete|change)|approval\b/.test(text) ? "ask" : /\bjust do it|go ahead without asking|allow\b/.test(text) ? "allow" : "ask";
  const action = /\b(?:buy|purchase|shopping|buying)\b/.test(text) ? "purchase" : /\b(?:email|e-mail|send(?:ing)?)\b/.test(text) ? "send_message" : /\b(?:delete|remove)\b/.test(text) ? "delete" : /\b(?:change|edit|update)\b/.test(text) ? "change" : /\b(?:run|execute)\b/.test(text) ? "run_command" : null;
  return { action: action ?? "other", decision: action ? decision : "ask" };
}
