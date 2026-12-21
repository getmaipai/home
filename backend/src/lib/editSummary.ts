export function editSummary(
  before: Record<string, string | number>,
  after: Record<string, string | number>,
): string | null {
  const parts: string[] = [];
  for (const key of Object.keys(before)) {
    const oldValue = before[key];
    const newValue = after[key];
    if (oldValue !== newValue) {
      parts.push(`${key} from ${oldValue} to ${newValue}`);
    }
  }
  if (parts.length === 0) return null;
  return `You changed ${parts.join(" and ")}.`;
}