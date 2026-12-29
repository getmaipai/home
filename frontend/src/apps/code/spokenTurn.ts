// Voice in a coding session: which approval card the microphone may answer (the hub decides what was said), and speaking the hub's
// checked line when a turn that was started by dictation ends or stops to wait for the person.
import { useCallback, useEffect, useRef } from "react";
import type { CodeMessage } from "./codeApi";

/** The socket query naming the one approval card waiting, or "" when there is none or more than one. */
export function approvalSocketQuery(sessionId: string, messages: readonly CodeMessage[]): string {
  const waiting = messages.flatMap((m) => m.parts.flatMap((p) => (p.type === "approval" && p.status === "pending" ? [p.request_id] : [])));
  return waiting.length === 1 ? `?coding_session=${encodeURIComponent(sessionId)}&coding_request=${encodeURIComponent(waiting[0]!)}` : "";
}

/** `heard` when dictation put words in the box, `sent` when the message goes; the line follows the end of that turn. */
export function useSpokenTurn({ running, fetchLine, speak }: { running: boolean; fetchLine: () => Promise<string>; speak: (line: string) => void }): { heard: () => void; sent: () => void } {
  const dictated = useRef(false);
  const byVoice = useRef(false);
  const wasRunning = useRef(running);
  const latest = useRef({ fetchLine, speak });
  latest.current = { fetchLine, speak };
  useEffect(() => {
    const ended = wasRunning.current && !running;
    wasRunning.current = running;
    if (!ended || !byVoice.current) return;
    byVoice.current = false;
    // A lost line is silence, never a guess.
    void latest.current.fetchLine().then((line) => latest.current.speak(line)).catch(() => undefined);
  }, [running]);
  return {
    heard: useCallback(() => { dictated.current = true; }, []),
    sent: useCallback(() => { byVoice.current = dictated.current; dictated.current = false; }, []),
  };
}
