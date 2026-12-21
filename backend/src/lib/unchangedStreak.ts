export function unchangedStreak(
  history: readonly { answer: "yes" | "no"; edited: boolean }[],
): number {
  let streak = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]!;
    if (entry.answer === "yes" && !entry.edited) {
      streak++;
    } else {
      break;
    }
  }
  return streak;
}
