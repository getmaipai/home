import { useEffect, useState } from "react";
import { elapsedWords } from "./codeTranscript";
import { waitingWords } from "./codeWords";

/** I10: the line right above a held request (approval, question, look): an attention dot, "Waiting for you" and how long it has waited. Kit status tokens only. */
export function WaitingLine({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const start = Date.parse(since);
  const elapsed = Number.isNaN(start) ? "" : elapsedWords(now - start);
  return <p data-slot="waiting-line" role="status" className="flex items-center gap-2 pb-2 text-supporting font-medium" style={{ color: "var(--status-attention-ink)" }}>
    <span aria-hidden data-slot="waiting-dot" className="size-2 shrink-0 rounded-full" style={{ background: "var(--status-attention-ink)" }} />
    <span>{waitingWords()}</span>
    {elapsed ? <span className="tabular-nums text-muted-foreground">{`· ${elapsed}`}</span> : null}
  </p>;
}
