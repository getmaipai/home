// The composer's one answer-style control (owner design, 2026-11-01): Instant, Thinking. Plain words only, grade 6, no resource or
// system-state words (noResourceWordsInUserCopy tests scan these lines on both sides).
export const MODE_CHOICES = [
  { id: "instant", word: "Instant", line: "Quick answers." },
  { id: "thinking", word: "Thinking", line: "Slower answers, only for you." },
] as const;
export type ModeChoiceId = (typeof MODE_CHOICES)[number]["id"];
export const MODE_LINES: readonly string[] = MODE_CHOICES.flatMap((choice) => [choice.word, choice.line]);
