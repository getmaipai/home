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