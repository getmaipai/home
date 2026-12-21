const LIST_MARKER = /^\s*(?:\d+\.|\d+\)|-|\*)\s+/;

export function planSteps(text: string, max: number): string[] {
  if (max <= 0) return [];
  const seen = new Set<string>();
  const steps: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.replace(LIST_MARKER, "").trim();
    if (line.length === 0) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push(line);
    if (steps.length >= max) break;
  }
  return steps;
}
