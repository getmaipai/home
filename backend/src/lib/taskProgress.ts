export function taskProgress(
  steps: readonly string[],
  done: number,
  status: "working" | "waiting" | "paused" | "done" | "cancelled",
): string {
  if (status === "done") return "Done";
  if (status === "cancelled") return "Stopped";
  if (status === "waiting") return "Waiting for you";
  if (status === "paused") {
    if (steps.length === 0) return "Paused";
    const next = Math.min(done + 1, steps.length);
    return `Paused at step ${next} of ${steps.length}`;
  }
  if (steps.length === 0) return "Planning";
  if (done >= steps.length) return "Writing the result";
  return `Step ${done + 1} of ${steps.length}: ${steps[done] ?? ""}`;
}