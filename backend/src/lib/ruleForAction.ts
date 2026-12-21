export function ruleForAction(
  rules: readonly { action: string; decision: "allow" | "ask" | "block" }[],
  action: string,
  restricted: boolean,
): "allow" | "ask" | "block" | null {
  const rule = rules.find((r) => r.action === action);
  if (!rule) return null;
  if (restricted && rule.decision === "allow") return "ask";
  return rule.decision;
}