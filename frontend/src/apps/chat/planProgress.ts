export function planProgress(steps: readonly { state: "done" | "failed" | "running" }[]): string | null {
  if (steps.length === 0) return null;
  if (steps.some((step) => step.state === "running")) return null;
  const done = steps.filter((step) => step.state === "done").length;
  const failed = steps.filter((step) => step.state === "failed").length;
  let text = `${done} of ${steps.length} done`;
  if (failed > 0) text += `, ${failed} failed`;
  return text;
}
