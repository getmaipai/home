import { useState } from "react";
import { i18n } from "@lingui/core";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { formatDate } from "@/lib/format";
import type { GoalBody, GoalStatus, GoalView } from "@/lib/api";
import { GoalForm } from "./GoalForm";
import { GoalReviews } from "./GoalReviews";

const STATUS_LABEL: Record<GoalStatus, () => string> = {
  active: () => i18n._({ id: "Active", message: "Active" }),
  paused: () => i18n._({ id: "Paused", message: "Paused" }),
  done: () => i18n._({ id: "Done", message: "Done" }),
};

/** A plain count of days in a row. Never a word about a gap: nothing yet reads as an invitation to start. */
export function streakLine(streak: number): string {
  return streak > 0 ? i18n._({ id: "{count, plural, one {# day in a row} other {# days in a row}}", message: "{count, plural, one {# day in a row} other {# days in a row}}", values: { count: streak } }) : i18n._({ id: "Start today", message: "Start today" });
}

export interface GoalActions {
  busy: boolean;
  save: (id: string, body: GoalBody) => Promise<unknown>;
  setStatus: (id: string, status: GoalStatus) => void;
  remove: (id: string) => void;
  review: (id: string) => void;
  markDone: (id: string) => void;
  takeBack: (id: string) => void;
}

/** One goal: what and why, the daily practice with its one-tap Done today, and the buttons to review, edit, pause, finish or delete it. */
export function GoalItem({ goal, actions }: { goal: GoalView; actions: GoalActions }) {
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState(false);
  if (editing) return <li className="list-none"><GoalForm goal={goal} busy={actions.busy} onCancel={() => setEditing(false)} onSave={(body) => { void actions.save(goal.id, body).then((saved) => { if (saved) setEditing(false); }); }} /></li>;
  const closed = goal.status === "done";
  return <li className="flex list-none flex-col gap-3 border-b py-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><h2 className="m-0 text-body font-medium">{goal.title}</h2>
        <p className="m-0 text-supporting text-muted-foreground">{goal.why}</p>
        {goal.target_date ? <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "Aiming for {date}", message: "Aiming for {date}", values: { date: formatDate(new Date(`${goal.target_date}T12:00:00`), { year: "numeric", month: "long", day: "numeric" }) } })}</p> : null}</div>
      <Badge variant="secondary">{STATUS_LABEL[goal.status]()}</Badge>
    </div>
    {goal.practice ? <div className="flex flex-wrap items-center gap-3">
      <span className="min-w-0 text-body">{i18n._({ id: "Daily: {practice}", message: "Daily: {practice}", values: { practice: goal.practice } })}{goal.practice_time ? <span className="text-muted-foreground">{` · ${goal.practice_time}`}</span> : null}</span>
      <span aria-live="polite" className="text-supporting text-muted-foreground">{streakLine(goal.streak)}</span>
      {goal.done_today
        ? <><Badge>{i18n._({ id: "Done today", message: "Done today" })}</Badge><Button size="sm" variant="outline" disabled={actions.busy} onClick={() => actions.takeBack(goal.id)}>{i18n._({ id: "Undo", message: "Undo" })}</Button></>
        : <Button size="sm" disabled={actions.busy || closed} onClick={() => actions.markDone(goal.id)}>{i18n._({ id: "Done today", message: "Done today" })}</Button>}
    </div> : null}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={actions.busy} onClick={() => actions.review(goal.id)}>{i18n._({ id: "Review this goal", message: "Review this goal" })}</Button>
      <Button size="sm" variant="outline" onClick={() => setEditing(true)}>{i18n._({ id: "Edit", message: "Edit" })}</Button>
      {goal.status === "active" ? <Button size="sm" variant="outline" disabled={actions.busy} onClick={() => actions.setStatus(goal.id, "paused")}>{i18n._({ id: "Pause", message: "Pause" })}</Button> : <Button size="sm" variant="outline" disabled={actions.busy} onClick={() => actions.setStatus(goal.id, "active")}>{goal.status === "done" ? i18n._({ id: "Reopen", message: "Reopen" }) : i18n._({ id: "Resume", message: "Resume" })}</Button>}
      {goal.status !== "done" ? <Button size="sm" variant="outline" disabled={actions.busy} onClick={() => actions.setStatus(goal.id, "done")}>{i18n._({ id: "Mark done", message: "Mark done" })}</Button> : null}
      <Button size="sm" variant="outline" aria-expanded={notes} onClick={() => setNotes(!notes)}>{goal.review_count > 0 ? i18n._({ id: "Reviews ({count})", message: "Reviews ({count})", values: { count: goal.review_count } }) : i18n._({ id: "Reviews", message: "Reviews" })}</Button>
      <Button size="sm" variant="outline" disabled={actions.busy} onClick={() => actions.remove(goal.id)}>{i18n._({ id: "Delete", message: "Delete" })}</Button>
    </div>
    {notes ? <GoalReviews goalId={goal.id} /> : null}
  </li>;
}
