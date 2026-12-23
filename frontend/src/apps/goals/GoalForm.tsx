import { useState } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import type { GoalBody, GoalView } from "@/lib/api";

/** The goal fields, for adding one and for editing one. A time only makes sense with a practice, so the time box waits for it. */
export function GoalForm({ goal, busy, onSave, onCancel }: { goal?: GoalView; busy: boolean; onSave: (body: GoalBody) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(goal?.title ?? "");
  const [why, setWhy] = useState(goal?.why ?? "");
  const [date, setDate] = useState(goal?.target_date ?? "");
  const [practice, setPractice] = useState(goal?.practice ?? "");
  const [time, setTime] = useState(goal?.practice_time ?? "");
  const [line, setLine] = useState<string | null>(null);
  const key = goal?.id ?? "new";
  const save = () => {
    if (!title.trim()) { setLine(i18n._({ id: "Give the goal a title.", message: "Give the goal a title." })); return; }
    if (!why.trim()) { setLine(i18n._({ id: "Say why this goal matters to you, in one sentence.", message: "Say why this goal matters to you, in one sentence." })); return; }
    setLine(null);
    onSave({ title: title.trim(), why: why.trim(), target_date: date || null, practice: practice.trim() || null, practice_time: practice.trim() && time ? time : null });
  };
  return <form className="flex flex-col gap-3 border-b p-4" onSubmit={(event) => { event.preventDefault(); save(); }}>
    <div className="flex flex-col gap-1"><label htmlFor={`goal-title-${key}`} className="text-supporting text-muted-foreground">{i18n._({ id: "Goal", message: "Goal" })}</label><Input id={`goal-title-${key}`} value={title} maxLength={80} placeholder={i18n._({ id: "Run a 10k", message: "Run a 10k" })} onChange={(event) => setTitle(event.target.value)} /></div>
    <div className="flex flex-col gap-1"><label htmlFor={`goal-why-${key}`} className="text-supporting text-muted-foreground">{i18n._({ id: "Why it matters, in one sentence", message: "Why it matters, in one sentence" })}</label><Input id={`goal-why-${key}`} value={why} maxLength={200} placeholder={i18n._({ id: "I want to feel strong again.", message: "I want to feel strong again." })} onChange={(event) => setWhy(event.target.value)} /></div>
    <div className="flex flex-wrap gap-3">
      <div className="flex flex-col gap-1"><label htmlFor={`goal-date-${key}`} className="text-supporting text-muted-foreground">{i18n._({ id: "Target date (optional)", message: "Target date (optional)" })}</label><Input id={`goal-date-${key}`} type="date" value={date} onChange={(event) => setDate(event.target.value)} /></div>
      <div className="flex min-w-56 flex-1 flex-col gap-1"><label htmlFor={`goal-practice-${key}`} className="text-supporting text-muted-foreground">{i18n._({ id: "Daily practice (optional)", message: "Daily practice (optional)" })}</label><Input id={`goal-practice-${key}`} value={practice} maxLength={120} placeholder={i18n._({ id: "Run 2 km", message: "Run 2 km" })} onChange={(event) => setPractice(event.target.value)} /></div>
      <div className="flex flex-col gap-1"><label htmlFor={`goal-time-${key}`} className="text-supporting text-muted-foreground">{i18n._({ id: "Nudge me at (optional)", message: "Nudge me at (optional)" })}</label><Input id={`goal-time-${key}`} type="time" value={time} disabled={!practice.trim()} onChange={(event) => setTime(event.target.value)} /></div>
    </div>
    {line ? <p role="alert" className="m-0">{line}</p> : null}
    <div className="flex gap-2">
      <Button type="submit" disabled={busy}>{goal ? i18n._({ id: "Save goal", message: "Save goal" }) : i18n._({ id: "Add goal", message: "Add goal" })}</Button>
      <Button type="button" variant="outline" onClick={onCancel}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
    </div>
  </form>;
}
