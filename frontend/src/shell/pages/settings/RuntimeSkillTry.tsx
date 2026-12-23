import { i18n } from "@lingui/core";
import { useState } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { DialogSection } from "@maipai/ui/src/ui/dialog";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api } from "@/lib/api";
import { flowErrorText } from "@/shell/pages/companionFlow/errors";

/** HOME-10: Try a phrase. Sends one typed phrase with the skill exactly as it is on screen, saved or not, to a temporary draft chat (the same
 * mechanism as Try it for synths). Nothing is stored; Home limits how many phrases one person can try. Shows the reply and whether the skill was used. */
type Line = { who: "you" | "it"; text: string; used?: boolean };

export function RuntimeSkillTry({ draft, disabled }: { draft: () => { name: string; when_to_use: string; instructions: string }; disabled: boolean }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [left, setLeft] = useState<number | null>(null);
  const [conversationId, setConversationId] = useState<string | undefined>();
  async function send() {
    const message = text.trim();
    if (!message || busy || disabled) return;
    setBusy(true); setError(""); setText(""); setLines((current) => [...current, { who: "you", text: message }]);
    try {
      const turn = await api.tryRuntimeSkill({ ...draft(), message, ...(conversationId ? { conversation_id: conversationId } : {}) });
      if (typeof turn.conversation_id === "string") setConversationId(turn.conversation_id);
      if (typeof turn.remaining === "number") setLeft(turn.remaining);
      setLines((current) => [...current, { who: "it", text: turn.reply?.text ?? "", used: turn.used_skill === true }]);
    } catch (e) { setError(flowErrorText(e)); } finally { setBusy(false); }
  }
  return (
    <>
    <DialogSection title={i18n._({ id: "Try a phrase", message: "Try a phrase" })}>
      <p className="text-body text-muted-foreground">{i18n._({ id: "Type something you might say. Home answers it with this skill as it is on this screen, before you save. Nothing here is saved or remembered.", message: "Type something you might say. Home answers it with this skill as it is on this screen, before you save. Nothing here is saved or remembered." })}</p>
      <div className="flex flex-col gap-2" aria-live="polite" data-testid="skill-try-lines">
        {lines.map((line, index) => <div key={index} className={line.who === "you" ? "self-end rounded-2xl bg-muted px-3 py-2 text-body" : "self-start rounded-2xl border px-3 py-2 text-body"}>
          <p>{line.text}</p>
          {line.who === "it" ? <p className="text-caption text-muted-foreground">{line.used ? i18n._({ id: "Used the skill", message: "Used the skill" }) : i18n._({ id: "Did not use the skill for this phrase", message: "Did not use the skill for this phrase" })}</p> : null}
        </div>)}
        {busy ? <p className="text-body text-muted-foreground">{i18n._({ id: "Thinking", message: "Thinking" })}</p> : null}
      </div>
      {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
      <div className="flex items-center gap-2">
        <Input aria-label={i18n._({ id: "Phrase to try", message: "Phrase to try" })} maxLength={500} value={text} disabled={disabled || busy} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void send(); } }} />
        <Button variant="secondary" shape="pill" disabled={disabled || busy || !text.trim()} onClick={() => void send()}>{i18n._({ id: "Try", message: "Try" })}</Button>
      </div>
      {left !== null ? <p className="text-caption text-muted-foreground">{i18n._({ id: "{left} practice phrases left", message: "{left} practice phrases left", values: { left } })}</p> : null}
    </DialogSection>
    </>
  );
}
