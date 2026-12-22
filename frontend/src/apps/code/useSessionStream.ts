import { useEffect, useRef, useState } from "react";
import type { CodeMessage } from "./codeApi";

export type SessionStreamFrame = { seq: number; type: "coding_message" | "coding_message_update"; data: CodeMessage } | { type: "heartbeat" | "end" };

/** Parse complete newline-delimited frames, retaining a partial final line for the next chunk. */
export function parseSessionFrames(buffer: string, chunk: string): { frames: SessionStreamFrame[]; rest: string } {
  const lines = (buffer + chunk).split("\n");
  const rest = lines.pop() ?? "";
  const frames: SessionStreamFrame[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as Partial<SessionStreamFrame>;
      if (value.type === "heartbeat" || value.type === "end") frames.push(value as SessionStreamFrame);
      else if ((value.type === "coding_message" || value.type === "coding_message_update") && typeof value.seq === "number" && value.data) frames.push(value as SessionStreamFrame);
    } catch { /* Ignore an invalid line and keep reading the stream. */ }
  }
  return { frames, rest };
}

export function useSessionStream(id: string, initialCursor: number, onMessage: (message: CodeMessage) => void, reportFallback?: (enabled: boolean) => void): boolean {
  const [pollingFallback, setPollingFallback] = useState(false);
  const cursorRef = useRef(initialCursor);
  const messageRef = useRef(onMessage);
  const fallbackRef = useRef(reportFallback);
  cursorRef.current = Math.max(cursorRef.current, initialCursor);
  messageRef.current = onMessage;
  fallbackRef.current = reportFallback;
  useEffect(() => {
    let stopped = false;
    let controller: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let cursor = cursorRef.current;
    setPollingFallback(false); fallbackRef.current?.(false);

    const connect = async () => {
      controller = new AbortController();
      try {
        const response = await fetch(`/api/code/sessions/${encodeURIComponent(id)}/stream?after=${cursor}`, { credentials: "include", signal: controller.signal });
        if (!response.ok || !response.body) throw new Error("Stream unavailable");
        failures = 0;
        setPollingFallback(false); fallbackRef.current?.(false);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!stopped) {
          const { done, value } = await reader.read();
          if (done) throw new Error("Stream ended");
          const parsed = parseSessionFrames(buffer, decoder.decode(value, { stream: true }));
          buffer = parsed.rest;
          for (const frame of parsed.frames) {
            if (frame.type === "end") { stopped = true; return; }
            if (frame.type === "coding_message" || frame.type === "coding_message_update") {
              cursor = Math.max(cursor, frame.seq);
              messageRef.current(frame.data);
            }
          }
        }
      } catch {
        if (stopped || controller?.signal.aborted) return;
        failures++;
        if (failures >= 2) { setPollingFallback(true); fallbackRef.current?.(true); }
        const delay = Math.min(1000 * 2 ** (failures - 1), 15_000);
        await new Promise<void>((resolve) => { timer = setTimeout(resolve, delay); });
        if (!stopped) void connect();
      }
    };
    void connect();
    return () => { stopped = true; if (timer) clearTimeout(timer); controller?.abort(); };
  }, [id]);
  return pollingFallback;
}
