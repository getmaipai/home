import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { List } from "@maipai/ui/src/primitives/List";
import { Section } from "@maipai/ui/src/primitives/Section";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Button } from "@maipai/ui/src/ui/button";
import { api, type JournalEntryInfo } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { formatDateTime } from "@/lib/format";
import { StatusCard } from "@maipai/ui/src/elements/status-card";

/** A runner that threw means the world changed under the undo; the person gets this sentence, never server text. */
const UNDO_FAILED_MESSAGE = "That change could not be undone. It may have changed since.";

function whenText(iso: string): string {
  return formatDateTime(iso);
}

/** ACTION-UNDO-03 part D: this person's journalled changes, newest first, each undoable on its own or as part of its batch. */
export function UndoHistorySection() {
  const queryClient = useQueryClient();
  const query = useQuery<{ entries: JournalEntryInfo[] }>({ queryKey: ["change-journal"], queryFn: api.changeJournal });
  const [error, setError] = useState<string | null>(null);

  async function undo(entry: JournalEntryInfo) {
    setError(null);
    try {
      await api.undoJournalEntry(entry.id);
      await queryClient.invalidateQueries({ queryKey: ["change-journal"] });
    } catch (cause) {
      setError(errorLine(cause, i18n._({ id: UNDO_FAILED_MESSAGE, message: UNDO_FAILED_MESSAGE })));
    }
  }

  async function undoBatch(batchId: string) {
    setError(null);
    try {
      await api.undoJournalBatch(batchId);
      await queryClient.invalidateQueries({ queryKey: ["change-journal"] });
    } catch (cause) {
      setError(errorLine(cause, i18n._({ id: UNDO_FAILED_MESSAGE, message: UNDO_FAILED_MESSAGE })));
    }
  }

  // Entries arrive newest first, so the first row carrying a batchId is that
  // batch's representative: it carries the one "Undo all" action.
  function batchCount(rows: JournalEntryInfo[], entry: JournalEntryInfo): number {
    if (!entry.batchId) return 0;
    return rows.filter((row) => row.batchId === entry.batchId).length;
  }

  function representsBatch(rows: JournalEntryInfo[], entry: JournalEntryInfo): boolean {
    return !!entry.batchId && batchCount(rows, entry) >= 2 && rows.find((row) => row.batchId === entry.batchId)?.id === entry.id;
  }

  return (
    <Section heading={i18n._({ id: "Undo history", message: "Undo history" })}>
      <p className="text-supporting text-muted-foreground">{i18n._({ id: "Home keeps a private record of each change it makes to your mail, calendar and contacts, so you can undo it.", message: "Home keeps a private record of each change it makes to your mail, calendar and contacts, so you can undo it." })}</p>
      {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
      <AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => query.refetch()} errorMessage={i18n._({ id: "Could not load your undo history.", message: "Could not load your undo history." })} loadingLabel={i18n._({ id: "Loading undo history", message: "Loading undo history" })}>
        {(data) => {
          // Defensive: the shared Settings test fixture answers unknown routes
          // with "{}", and a malformed answer must render empty, not crash.
          const rows = data.entries ?? [];
          return rows.length === 0 ? <EmptyState icon="inbox" text={i18n._({ id: "Nothing to undo yet.", message: "Nothing to undo yet." })} /> : (
            <List items={rows} getKey={(entry) => entry.id} label={i18n._({ id: "Changes you can undo", message: "Changes you can undo" })} renderItem={(entry) => (
              <div className="flex min-w-0 flex-1 flex-col gap-1 py-1">
                <span className="truncate text-row font-medium">{entry.what}</span>
                <span className="text-supporting text-muted-foreground">{i18n._({ id: "{whenText} by {tool}", message: "{whenText} by {tool}", values: { whenText: whenText(entry.at), tool: entry.tool } })}</span>
              </div>
            )} renderAction={(entry) => (
              <div className="flex gap-2">
                {representsBatch(rows, entry) && entry.batchId ? (
                  <Button variant="ghost" onClick={() => void undoBatch(entry.batchId!)}>{i18n._({ id: "Undo all {count}", message: "Undo all {count}", values: { count: batchCount(rows, entry) } })}</Button>
                ) : null}
                {entry.usedAt ? (
                  <span className="text-supporting text-muted-foreground">{i18n._({ id: "Undone", message: "Undone" })}</span>
                ) : entry.cannotBeUndone ? (
                  <span className="text-supporting text-muted-foreground">{i18n._({ id: "cannot be undone", message: "cannot be undone" })}</span>
                ) : entry.undoable ? (
                  <Button variant="ghost" aria-label={i18n._({ id: "Undo {what}", message: "Undo {what}", values: { what: entry.what } })} onClick={() => void undo(entry)}>{i18n._({ id: "Undo", message: "Undo" })}</Button>
                ) : null}
              </div>
            )} />
          );
        }}
      </AsyncState>
    </Section>
  );
}
