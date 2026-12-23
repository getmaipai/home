import { i18n } from "@lingui/core";
import { useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { DialogSection } from "@maipai/ui/src/ui/dialog";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, type CompanionDraftPersonality } from "@/lib/api";
import { flowErrorText } from "@/shell/pages/companionFlow/errors";

/** COMP-10: practice messages to the draft as it is on screen, saved or not. Nothing is stored: it is a temporary chat on the hub, and the draft is sent with each message and never written. */
export const TRY_MESSAGES = 20;
type Line = { who: "you" | "it"; text: string };

export function TryItChat({ companionId, name, draft, disabled }: { companionId: string; name: string; draft: () => CompanionDraftPersonality; disabled?: boolean }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(0);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const left = Math.max(0, TRY_MESSAGES - sent);
  async function send() {
    const message = text.trim();
    if (!message || busy || left === 0) return;
    setBusy(true); setError(""); setText(""); setLines((current) => [...current, { who: "you", text: message }]); setSent((count) => count + 1);
    try {
      const turn = await api.tryCompanionDraft(companionId, message, draft(), conversationId);
      setConversationId(turn.conversation_id);
      setLines((current) => [...current, { who: "it", text: turn.reply.text }]);
    } catch (e) { setError(flowErrorText(e)); } finally { setBusy(false); }
  }
  return (
    <>
    <DialogSection title={i18n._({ id: "Try it", message: "Try it" })}>
      <p className="text-body text-muted-foreground">{i18n._({ id: "Chat with {name} as it is on this screen, before you save. Nothing here is saved or remembered.", message: "Chat with {name} as it is on this screen, before you save. Nothing here is saved or remembered.", values: { name: name || i18n._({ id: "your synth", message: "your synth" }) } })}</p>
      <div className="flex flex-col gap-2" aria-live="polite" data-testid="try-lines">
        {lines.map((line, index) => <p key={index} className={line.who === "you" ? "self-end rounded-2xl bg-muted px-3 py-2 text-body" : "self-start rounded-2xl border px-3 py-2 text-body"}>{line.text}</p>)}
        {busy ? <p className="text-body text-muted-foreground">{i18n._({ id: "Thinking", message: "Thinking" })}</p> : null}
      </div>
      {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
      <div className="flex items-center gap-2">
        <Input aria-label={i18n._({ id: "Message to try", message: "Message to try" })} maxLength={500} value={text} disabled={disabled || busy || left === 0} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void send(); }} placeholder={i18n._({ id: "Say something", message: "Say something" })} />
        <Button variant="secondary" shape="pill" disabled={disabled || busy || left === 0 || !text.trim()} onClick={() => void send()}>{i18n._({ id: "Send", message: "Send" })}</Button>
      </div>
      <p className="text-caption text-muted-foreground">{left === 0 ? i18n._({ id: "You have used all {total} practice messages. Save the synth, then chat with it for real.", message: "You have used all {total} practice messages. Save the synth, then chat with it for real.", values: { total: TRY_MESSAGES } }) : i18n._({ id: "{left} of {total} practice messages left", message: "{left} of {total} practice messages left", values: { left, total: TRY_MESSAGES } })}</p>
    </DialogSection>
    </>
  );
}
