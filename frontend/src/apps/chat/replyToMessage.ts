// REPLY-01: one tap on a reply quotes its opening lines in the composer and puts the cursor in the box.
import { useAui, useAuiState } from "@assistant-ui/react";
import { messageText } from "@/apps/chat/chatMessageText";
import { composerField } from "@/shell/pages/chatShortcuts";

const EXCERPT_LINES = 2;
const EXCERPT_CHARS = 160;

/** A reply's opening lines as plain words: no markdown marks, cut short with an ellipsis when there is more. */
export function replyExcerpt(text: string): string {
  const lines = text.split("\n")
    .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+|```.*$)/, "").replace(/\*\*|__|`/g, "").trim())
    .filter(Boolean);
  const head = lines.slice(0, EXCERPT_LINES).join("\n");
  if (head.length > EXCERPT_CHARS) return `${head.slice(0, EXCERPT_CHARS).trimEnd()}…`;
  return lines.length > EXCERPT_LINES ? `${head}…` : head;
}

/** What the Reply button does, or null where there is nothing to quote (the person's own message, a reply with no words). */
export function useReplyToMessage(): (() => void) | null {
  const aui = useAui();
  const messageId = useAuiState((s) => s.message.id);
  const excerpt = useAuiState((s) => (s.message.role === "assistant" ? replyExcerpt(messageText(s.message)) : ""));
  if (!excerpt) return null;
  return () => {
    // The thread's composer, not `aui.composer()`: inside a message that is the edit composer.
    aui.thread().composer().setQuote({ text: excerpt, messageId });
    composerField()?.focus();
  };
}
