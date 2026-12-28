import { i18n } from "@lingui/core";
import { useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { api, isOwnerOrAdminRole } from "@/lib/api";
import { isAdultRole } from "@/lib/audience";
import { formatDate } from "@/lib/format";

const KIND_LABEL = { note: () => i18n._({ id: "Note", message: "Note" }), journal: () => i18n._({ id: "Journal", message: "Journal" }), log: () => i18n._({ id: "Log", message: "Log" }) };

/** What the adult wrote in their own Notes, Journal and Log since the last review. Display only; nothing here is sent anywhere. Adults only: anyone else sees nothing and no request is made. */
function OwnNotes({ goalId }: { goalId: string }) {
  const query = useQuery({ queryKey: ["goal-review-notes", goalId], queryFn: () => api.goalReviewNotes(goalId), retry: false });
  const lines = Array.isArray(query.data?.notes) ? query.data.notes : null;
  if (!lines) return null;
  return <section aria-label={i18n._({ id: "Your notes since the last review", message: "Your notes since the last review" })} className="flex flex-col gap-2">
    <strong className="text-supporting">{i18n._({ id: "Your notes since the last review", message: "Your notes since the last review" })}</strong>
    {lines.length === 0
      ? <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "Nothing written in your Notes, Journal or Log since the last review.", message: "Nothing written in your Notes, Journal or Log since the last review." })}</p>
      : <ul className="m-0 flex list-none flex-col gap-1 p-0">{lines.map((line) => <li key={line.id} className="text-supporting"><span className="text-muted-foreground">{`${KIND_LABEL[line.kind]()} · ${formatDate(new Date(`${line.date}T12:00:00`), { month: "short", day: "numeric" })}: `}</span>{line.text}</li>)}</ul>}
  </section>;
}

/** The dated notes a goal's finished reviews left, newest first, with an adult's own writing since the last one. */
export function GoalReviews({ goalId }: { goalId: string }) {
  const person = useContext(WakeWordPersonContext);
  const adult = !!person && (isOwnerOrAdminRole(person.role) || isAdultRole(person.role));
  return <div className="flex flex-col gap-4">{adult ? <OwnNotes goalId={goalId} /> : null}<ReviewList goalId={goalId} /></div>;
}

function ReviewList({ goalId }: { goalId: string }) {
  const query = useQuery({ queryKey: ["goal-reviews", goalId], queryFn: () => api.goalReviews(goalId) });
  // A reply that is not a list (an empty {}) reads as no notes, never a crash.
  const notes = Array.isArray(query.data) ? query.data : [];
  if (query.isError) return <p role="alert" className="m-0 text-supporting">{i18n._({ id: "Could not load the review notes. Check your connection and try again.", message: "Could not load the review notes. Check your connection and try again." })}</p>;
  if (query.data && notes.length === 0) return <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "No reviews yet. Review this goal and the notes show here.", message: "No reviews yet. Review this goal and the notes show here." })}</p>;
  return <ul className="m-0 flex list-none flex-col gap-3 p-0">
    {notes.map((note) => <li key={note.id} className="flex flex-col gap-1 border-l-2 pl-3">
      <strong className="text-supporting">{formatDate(note.created_at, { year: "numeric", month: "long", day: "numeric" })}</strong>
      {(Array.isArray(note.answers) ? note.answers : []).filter((a) => a.answer).map((a) => <p key={a.title} className="m-0 text-supporting"><span className="text-muted-foreground">{a.title}: </span>{a.answer}</p>)}
    </li>)}
  </ul>;
}
