// DETAIL-01: how much of what the camera sees a question wants. Code sizes the camera block; the model still writes the words.
// Closed vocabulary on purpose (RULES-AND-LEARNED-COMPONENTS, "counted closed-vocabulary property named by an accepted design record":
// data-scratch human-detail-and-originality 3a). A question matches a form WHOLE or it is `gist`; nothing here guesses at meaning.
// `gist` keeps today's block, so an unmatched question is never given less than it had. The model's own way to more is look_now.
export type AnswerScope = "confirm" | "spot" | "gist" | "opinion" | "full";

const LEAD = "(?:hey |hi |ok |okay |so |well )?";
const TAIL = "(?: right now| now| there| at all| yet)?";
/** Yes or no questions about being seen: "can you see me", "are you looking at me". Whole-match only. */
const CONFIRM = new RegExp(`^${LEAD}(?:can|do|could|did) you (?:actually )?(?:see|spot|notice) me${TAIL}$|^${LEAD}(?:are you|r u) (?:looking at|watching) me${TAIL}$|^${LEAD}(?:can you|do you) see (?:me|us|anyone|somebody|someone)${TAIL}$`);
/** An explicit ask for the whole picture. */
const FULL = /\b(?:describe (?:everything|the (?:whole )?room|all)|everything (?:you|that you) (?:can )?see|all (?:of )?(?:it|that you see)|what exactly do you see|in detail|every ?thing)\b/;

export function answerScopeFor(utterance: string): AnswerScope {
  const text = utterance.toLowerCase().replace(/[?!.,]+/g, " ").replace(/\s+/g, " ").trim();
  if (FULL.test(text)) return "full";
  if (CONFIRM.test(text)) return "confirm";
  return "gist";
}

/** Said at the end of a scope-sized block, so a narrower block is never read as "nothing else is there". */
export const MORE_VISIBLE_LINE = "More is visible than is listed. Say only what is listed. If they want more, call look_now with detail full.";
