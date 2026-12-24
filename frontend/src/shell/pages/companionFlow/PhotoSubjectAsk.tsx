import { useId } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";

/**
 * The one question before a photo of a person is made to talk: is this you, or someone who said yes to this? Asked once per picture; the
 * answer is recorded with that picture's bytes, so a different picture asks again. Yes lets "Making it talk" run; No keeps the idle loop and the nod.
 */
export function PhotoSubjectAsk({ answer, busy, onAnswer }: { answer: "yes" | "no" | null; busy: boolean; onAnswer: (yes: boolean) => void }) {
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-2" data-testid="photo-subject-ask">
      <p id={labelId} className="text-body">{i18n._({ id: "Is this you, or someone who said yes to this?", message: "Is this you, or someone who said yes to this?" })}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant={answer === "yes" ? "default" : "outline"} shape="pill" aria-pressed={answer === "yes"} disabled={busy} onClick={() => onAnswer(true)}>{i18n._({ id: "Yes", message: "Yes" })}</Button>
        <Button variant={answer === "no" ? "default" : "outline"} shape="pill" aria-pressed={answer === "no"} disabled={busy} onClick={() => onAnswer(false)}>{i18n._({ id: "No", message: "No" })}</Button>
      </div>
    </div>
  );
}
