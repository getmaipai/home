// "Ask about this file": the file panel sits outside the composer's runtime, so it asks, and the composer of that session answers.
import { useEffect } from "react";
import { useAui } from "@assistant-ui/react";
import { mentionText } from "./filesView";

export const MENTION_EVENT = "maipai:composer-mention";
export interface MentionRequest { sessionId: string; path: string }

/** Returns false when no message box for this session is on screen. */
export function askAboutFile(sessionId: string, path: string): boolean {
  return !window.dispatchEvent(new CustomEvent<MentionRequest>(MENTION_EVENT, { detail: { sessionId, path }, cancelable: true }));
}

/** Mounted inside a composer's runtime: puts "@path" at the end of that session's message. */
export function ComposerMentionSink({ sessionId }: { sessionId: string | null }): null {
  const aui = useAui();
  useEffect(() => {
    if (!sessionId) return;
    const hear = (event: Event) => {
      const asked = (event as CustomEvent<MentionRequest>).detail;
      if (asked.sessionId !== sessionId || event.defaultPrevented) return;
      try {
        const composer = aui.composer();
        composer.setText(mentionText(composer.getState().text, asked.path));
        event.preventDefault();
      } catch { /* the composer is not mounted */ }
    };
    window.addEventListener(MENTION_EVENT, hear);
    return () => window.removeEventListener(MENTION_EVENT, hear);
  }, [aui, sessionId]);
  return null;
}
