export function planStepTitle(raw: string): string | null {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return null;
  if (collapsed.length > 80) return collapsed.slice(0, 79) + "\u2026";
  return collapsed;
}
