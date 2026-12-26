import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { joinSessionStore } from "./codeSessionStore";
import type { CodeMessage } from "./codeApi";

export { parseSessionFrames, type SessionStreamFrame } from "./codeSessionStore";

/** Joins the session's one shared stream (codeSessionStore); `onMessage` also fires for frames another screen opened the stream for. `ready` false waits (a screen that has no cursor yet). */
export function useSessionStream(id: string, initialCursor: number, onMessage: (message: CodeMessage) => void, reportFallback?: (enabled: boolean) => void, ready = true): boolean {
  const client = useQueryClient();
  const [pollingFallback, setPollingFallback] = useState(false);
  const cursorRef = useRef(initialCursor);
  const messageRef = useRef(onMessage);
  const fallbackRef = useRef(reportFallback);
  cursorRef.current = Math.max(cursorRef.current, initialCursor);
  messageRef.current = onMessage;
  fallbackRef.current = reportFallback;
  useEffect(() => {
    if (!ready) return;
    setPollingFallback(false); fallbackRef.current?.(false);
    return joinSessionStore(id, client, cursorRef.current, {
      onMessage: (message) => messageRef.current(message),
      onFallback: (on) => { setPollingFallback(on); fallbackRef.current?.(on); },
    });
  }, [id, ready, client]);
  return pollingFallback;
}
