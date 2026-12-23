import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { api, ApiError, type NoteProposal } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { formatDateTime } from "@/lib/format";

/** The review queue: edits your companion suggested, each with the note as it is now beside the suggested text. Only Accept changes a note. */
export function NoteSuggestions({ onBack, onOpenNote }: { onBack: () => void; onOpenNote: (noteId: string) => void }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, { text: string; noteId: string | null }>>({});
  const queue = useQuery({ queryKey: ["notes", "proposals"], queryFn: () => api.noteProposals(), retry: false });

  const decide = async (proposal: NoteProposal, accept: boolean) => {
    setBusy(proposal.id); setProblems((now) => { const rest = { ...now }; delete rest[proposal.id]; return rest; });
    try {
      if (accept) await api.acceptNoteProposal(proposal.id); else await api.rejectNoteProposal(proposal.id);
      await client.invalidateQueries({ queryKey: ["notes"] });
    } catch (error) {
      const changed = error instanceof ApiError && error.status === 409;
      const fallback = accept ? i18n._({ id: "Could not apply this suggestion.", message: "Could not apply this suggestion." }) : i18n._({ id: "Could not reject this suggestion.", message: "Could not reject this suggestion." });
      setProblems((now) => ({ ...now, [proposal.id]: { text: `${errorLine(error, fallback)} ${changed ? i18n._({ id: "Open the note to read its new text.", message: "Open the note to read its new text." }) : i18n._({ id: "Try again in a moment.", message: "Try again in a moment." })}`, noteId: changed ? proposal.note_id : null } }));
      if (changed) void client.invalidateQueries({ queryKey: ["notes", "proposals"] });
    } finally { setBusy(null); }
  };

  const proposals = queue.data?.proposals ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 font-medium">{i18n._({ id: "Suggestions", message: "Suggestions" })}</h3>
        <Button type="button" variant="secondary" onClick={onBack}>{i18n._({ id: "Back to notes", message: "Back to notes" })}</Button>
      </div>
      {queue.isLoading ? <p className="text-muted-foreground text-supporting">{i18n._({ id: "Loading suggestions…", message: "Loading suggestions…" })}</p>
        : queue.isError ? <EmptyState icon="alert-triangle" text={`${errorLine(queue.error, i18n._({ id: "Could not load the suggestions.", message: "Could not load the suggestions." }))} ${i18n._({ id: "Check that Home is running, then try again.", message: "Check that Home is running, then try again." })}`} actionLabel={i18n._({ id: "Try again", message: "Try again" })} onAction={() => { void queue.refetch(); }} />
        : !proposals.length ? <EmptyState icon="square-pen" text={i18n._({ id: "No suggestions are waiting. When your companion suggests a change to a note, it appears here and the note stays as it is until you accept.", message: "No suggestions are waiting. When your companion suggests a change to a note, it appears here and the note stays as it is until you accept." })} />
        : proposals.map((proposal) => (
          <section key={proposal.id} aria-label={proposal.note_title} className="flex min-w-0 flex-col gap-2 rounded-md border p-3">
            <p className="m-0 font-medium">{proposal.note_title}{proposal.scope === "household" ? ` · ${i18n._({ id: "Household", message: "Household" })}` : ""}</p>
            <p className="m-0 text-supporting">{proposal.summary}</p>
            <p className="text-muted-foreground m-0 text-supporting">{[proposal.author_name, formatDateTime(proposal.created_at)].filter(Boolean).join(" · ")}</p>
            {proposal.changed ? <p role="status" className="m-0 text-supporting">{i18n._({ id: "This note changed after the suggestion was made, so it cannot be applied. Open the note to read the new text.", message: "This note changed after the suggestion was made, so it cannot be applied. Open the note to read the new text." })}</p> : null}
            <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-muted-foreground text-supporting">{i18n._({ id: "Now", message: "Now" })}</span>
                <div data-testid="current-body" className="text-supporting max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border p-3">{proposal.current_body}</div>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-muted-foreground text-supporting">{i18n._({ id: "Suggested", message: "Suggested" })}</span>
                <div data-testid="proposed-body" className="text-supporting max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border p-3">{proposal.proposed_body}</div>
              </div>
            </div>
            {problems[proposal.id] ? (
              <div role="alert" className="flex flex-col gap-2">
                <p className="m-0 text-supporting">{problems[proposal.id]!.text}</p>
                {problems[proposal.id]!.noteId ? <Button type="button" variant="secondary" onClick={() => onOpenNote(problems[proposal.id]!.noteId!)}>{i18n._({ id: "Open the note", message: "Open the note" })}</Button> : null}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" disabled={busy !== null || !proposal.can_accept} onClick={() => void decide(proposal, true)}>{i18n._({ id: "Accept", message: "Accept" })}</Button>
              <Button type="button" variant="secondary" disabled={busy !== null} onClick={() => void decide(proposal, false)}>{i18n._({ id: "Reject", message: "Reject" })}</Button>
              {!proposal.can_accept && !proposal.changed ? <span className="text-muted-foreground text-supporting">{i18n._({ id: "Only an admin can apply a suggestion to a household note.", message: "Only an admin can apply a suggestion to a household note." })}</span> : null}
            </div>
          </section>
        ))}
    </div>
  );
}
