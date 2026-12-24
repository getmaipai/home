import { useEffect, useId, useRef, useState } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";

/**
 * The one question before a photo of a person is made to talk: is this you, or someone who said yes to this? Asked once per picture; the
 * answer is recorded with that picture's bytes, so a different picture asks again. Yes lets "Making it talk" run; No keeps the idle loop and the nod.
 * It sits directly under the preview and scrolls into view when it appears. After No it reads "You said no." with a Change answer button that
 * only asks the question again: nothing is recorded until Yes or No is clicked.
 */
export function PhotoSubjectAsk({ answer, busy, onAnswer }: { answer: "yes" | "no" | null; busy: boolean; onAnswer: (yes: boolean) => void }) {
  const labelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const [changing, setChanging] = useState(false);
  const declined = answer === "no" && !changing;
  useEffect(() => { root.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }, [declined]);
  if (declined) {
    return (
      <div ref={root} className="flex flex-wrap items-center gap-2" data-testid="photo-subject-ask">
        <p role="status" className="text-body">{i18n._({ id: "You said no.", message: "You said no." })}</p>
        <Button variant="outline" shape="pill" size="control" disabled={busy} onClick={() => setChanging(true)}>{i18n._({ id: "Change answer", message: "Change answer" })}</Button>
      </div>
    );
  }
  const answerWith = (yes: boolean) => { setChanging(false); onAnswer(yes); };
  return (
    <div ref={root} role="group" aria-labelledby={labelId} className="flex flex-col gap-2" data-testid="photo-subject-ask">
      <p id={labelId} className="text-body">{i18n._({ id: "Is this you, or someone who said yes to this?", message: "Is this you, or someone who said yes to this?" })}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant={answer === "yes" ? "default" : "outline"} shape="pill" size="control" aria-pressed={answer === "yes"} disabled={busy} onClick={() => answerWith(true)}>{i18n._({ id: "Yes", message: "Yes" })}</Button>
        <Button variant={answer === "no" ? "default" : "outline"} shape="pill" size="control" aria-pressed={answer === "no"} disabled={busy} onClick={() => answerWith(false)}>{i18n._({ id: "No", message: "No" })}</Button>
      </div>
    </div>
  );
}
