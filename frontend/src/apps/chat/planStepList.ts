export type PlanStep = { label: string; state: "done" | "failed" | "running" };

export function planStepList(
  calls: readonly { toolName: string; result?: unknown; isError?: boolean }[],
): PlanStep[] {
  if (calls.length < 2) return [];
  return calls.map((call) => ({
    label: call.toolName,
    state: call.isError ? "failed" : call.result === undefined ? "running" : "done",
  }));
}
