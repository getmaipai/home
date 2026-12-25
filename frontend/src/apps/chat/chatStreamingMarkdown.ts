import { citeMarkers } from "@/apps/chat/chatCitations";

export interface ChatMarkdownPreprocessContext {
  streaming: boolean;
}

/** Keep a trailing partial numeric citation hidden until its marker resolves. */
export function holdCitationTail(text: string): string {
  const unfinishedCitation = /\[(?:\d*)$/.exec(text);
  if (unfinishedCitation?.index !== undefined) return text.slice(0, unfinishedCitation.index);
  return text;
}

/**
 * A line that is only a number and a period ("391.") is an empty ordered-list item to Markdown,
 * which renders as start="391" and shows "91.". Escape the period so the number shows in full.
 * Fenced code is left alone.
 */
export function escapeBareNumberLines(text: string): string {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (fence === null) fence = marker.charAt(0);
        else if (marker[0] === fence) fence = null;
        return line;
      }
      if (fence !== null) return line;
      return line.replace(/^(\s{0,3}\d{1,9})\.(\s*)$/, "$1\\.$2");
    })
    .join("\n");
}

/** Map citations and withhold only an unresolved citation tail. */
export function streamingMarkdown(text: string): string {
  return citeMarkers(escapeBareNumberLines(holdCitationTail(text)));
}

/** Repair only the transient rendered copy; assistant-ui retains the original part text. */
export function preprocessChatMarkdown(text: string, { streaming }: ChatMarkdownPreprocessContext): string {
  return streaming ? streamingMarkdown(text) : citeMarkers(escapeBareNumberLines(text));
}
