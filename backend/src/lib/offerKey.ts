export function offerKey(personId: string, action: string): string | null {
  if (personId === "") return null;
  const normalized = action.toLowerCase().replace(/\s+/g, " ").trim();
  if (normalized === "") return null;
  return `${personId}:${normalized}`;
}
