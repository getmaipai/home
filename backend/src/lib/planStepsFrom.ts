export type PlanStepState = "done" | "running" | "failed";

export type PlanStep = { title: string; state: PlanStepState };

const STATE_MAP: Record<"ok" | "running" | "error", PlanStepState> = {
  ok: "done",
  running: "running",
  error: "failed",
};

export function planStepsFrom(
  calls: readonly { label: string; state: "ok" | "running" | "error" }[],
): PlanStep[] {
  return calls
    .map((call) => ({ title: call.label.trim(), state: STATE_MAP[call.state] }))
    .filter((step) => step.title.length > 0);
}