// The levels a computer can be worked at (docs/plans/computer-grants-2026-12-16.md). The ceiling is set here, on this computer; a run asks for a level
// and gets the lower of the two, whatever the hub says (threat G2).
export const LEVELS = ["look", "folders", "machine"] as const;
export type Level = (typeof LEVELS)[number];
export const isLevel = (value: unknown): value is Level => (LEVELS as readonly unknown[]).includes(value);
/** An unnamed or unknown level is read as the narrowest. */
export const effectiveLevel = (asked: unknown, ceiling: Level): Level => {
  const want: Level = isLevel(asked) ? asked : "look";
  return LEVELS.indexOf(want) <= LEVELS.indexOf(ceiling) ? want : ceiling;
};
