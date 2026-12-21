export type PlanStep = { label: string; state: "done" | "failed" | "running" };

export function planStepList(
  calls: readonly { toolName: string; result?: unknown; isError?: boolean; label?: string }[],
  outcome: "running" | "done" | "failed" = "running",
): PlanStep[] {
  const isResearchPlan = calls.some((call) => call.toolName === "research_plan");
  if (!isResearchPlan) return [];
  if (calls.length === 0) return [];
  return calls.map((call) => ({ label: call.label?.trim() || call.toolName, state: outcome }));
}
