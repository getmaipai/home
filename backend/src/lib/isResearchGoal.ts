const REPORT_PATTERN = /^(write|make|prepare)( me)? a report (on|about) /;
const PREFIXES = ["research ", "look into ", "find out everything about "] as const;

export function isResearchGoal(goal: string): boolean {
  const trimmed = goal.trim().toLowerCase();
  if (REPORT_PATTERN.test(trimmed)) return true;
  return PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}