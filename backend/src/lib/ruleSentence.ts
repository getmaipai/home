export function ruleSentence(action: string, decision: "allow" | "ask" | "block"): string | null {
  const trimmed = action.trim();
  if (trimmed.length === 0) return null;
  const tail = decision === "allow" ? "just do it" : decision === "ask" ? "ask me first" : "never";
  return `${trimmed} — ${tail}`;
}
