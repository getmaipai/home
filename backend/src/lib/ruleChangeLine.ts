export function ruleChangeLine(action: string, times: number): string | null {
  const trimmed = action.trim();
  if (trimmed.length === 0 || times < 20) return null;
  return `You said yes to "${trimmed}" ${times} times without changing it. Do this without asking from now on?`;
}
