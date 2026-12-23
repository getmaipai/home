import { useEffect, useRef, useState } from "react";
import { i18n } from "@lingui/core";
import { useAuiState } from "@assistant-ui/react";

/**
 * CHAT-11: tells a screen reader once, politely, that a reply is ready. It speaks only when a run ends on a complete
 * assistant message, never per token, and names the companion that answered when the turn carries it.
 */
export function ReplyAnnouncer() {
  const running = useAuiState((s) => s.thread.isRunning);
  const last = useAuiState((s) => s.thread.messages[s.thread.messages.length - 1]);
  const wasRunning = useRef(false);
  const [text, setText] = useState("");
  const done = last?.role === "assistant" && last.status?.type === "complete";
  const name = (last?.metadata?.custom?.answered_by as { name?: string } | undefined)?.name;
  useEffect(() => {
    if (running) { wasRunning.current = true; setText(""); return; }
    if (!wasRunning.current) return;
    wasRunning.current = false;
    if (done) setText(name ? i18n._({ id: "Reply ready from {name}", message: "Reply ready from {name}", values: { name } }) : i18n._({ id: "Reply ready", message: "Reply ready" }));
  }, [running, done, name]);
  return <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">{text}</span>;
}
