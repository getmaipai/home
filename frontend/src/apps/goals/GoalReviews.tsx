import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";

/** The dated notes a goal's finished reviews left, newest first. */
export function GoalReviews({ goalId }: { goalId: string }) {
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
