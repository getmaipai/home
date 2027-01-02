// What a card does with an ask or a question that holds hidden characters (the hub's one set, backend lib/hiddenChars): they are written as codes, an
// approval offers only Deny or "do this instead", and a question offers no ready-made answers. The hub refuses the allow too.
import { i18n } from "@lingui/core";
import { askTexts, hasHiddenChars, showHiddenChars } from "@maipai/home-backend/src/lib/hiddenChars";
import type { ApprovalChange } from "@maipai/ui/src/elements/approval-card";

/** Null for a clean ask. Otherwise the card props that replace the usual ones: pass no onDecide with them, so no Allow is drawn and no key answers one. */
export function hiddenAsk(ask: { detail?: string | undefined; change?: ApprovalChange | undefined }) {
  const { detail, change } = ask;
  if (!askTexts({ command: detail }, change).some(hasHiddenChars)) return null;
  return {
    ...(detail === undefined ? {} : { detail: showHiddenChars(detail) }),
    ...(change?.unsaved ? { change: { ...change, unsaved: change.unsaved.map(showHiddenChars) } } : {}),
    // The codes are already in the text; the kit's own marking would add a line about checking before allowing.
    markLookalikes: false,
    reason: i18n._({ id: "This has hidden characters, shown as codes, so it cannot be allowed. Say no, or say what to do instead.", message: "This has hidden characters, shown as codes, so it cannot be allowed. Say no, or say what to do instead." }),
  };
}

/** The question and its options as they may be drawn. With a hidden character anywhere, there are no options to pick: the person types their own answer. */
export function safeQuestion(question: string, options: readonly string[]): { question: string; options: readonly string[]; hidden: string | undefined } {
  if (![question, ...options].some(hasHiddenChars)) return { question, options, hidden: undefined };
  return { question: showHiddenChars(question), options: [], hidden: i18n._({ id: "This question has hidden characters, shown as codes. Type your own answer.", message: "This question has hidden characters, shown as codes. Type your own answer." }) };
}
