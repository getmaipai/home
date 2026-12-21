export function ruleForAction(
  rules: readonly { action: string; decision: "allow" | "ask" | "block" }[],
  action: string,
  restricted: boolean,
): "allow" | "ask" | "block" | null {
  const matching = rules.filter((r) => r.action === action);
  if (!matching.length) return null;
  const rank = { allow: 0, ask: 1, block: 2 } as const;
  const decision = matching.reduce<(typeof matching)[number]["decision"]>((best, rule) => rank[rule.decision] > rank[best] ? rule.decision : best, "allow");
  if (restricted && decision === "allow") return "ask";
  return decision;
}
