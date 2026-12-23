// DETAIL-01: how much of what the camera sees a question wants. No word or phrase pattern picks it (RULES.md rule 1): the model reads the
// question and chooses, guided by one line in the camera block; its way to more is look_now with detail full. The type and the "more is
// visible" line stay for a caller that already knows the scope from typed data.
export type AnswerScope = "confirm" | "spot" | "gist" | "opinion" | "full";

/** Said at the end of a scope-sized block, so a narrower block is never read as "nothing else is there". */
export const MORE_VISIBLE_LINE = "More is visible than is listed. Say only what is listed. If they want more, call look_now with detail full.";
