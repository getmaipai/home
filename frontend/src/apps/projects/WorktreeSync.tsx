// The sync parts of a worktree row: how far it is from the base branch, and the conflict list with its two taps. The row owns the dialogs and calls.
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import type { SyncWire } from "./projectsApi";

/** "2 ahead, 3 behind" in words; null when both are zero, so the row says nothing. */
export function syncFact(sync: SyncWire | null): string | null {
  if (!sync) return null;
  const parts = [
    sync.ahead > 0 ? i18n._({ id: "{count} ahead", message: "{count} ahead", values: { count: sync.ahead } }) : "",
    sync.behind > 0 ? i18n._({ id: "{count} behind", message: "{count} behind", values: { count: sync.behind } }) : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

/** The one message "Ask the worker" sends: the files, one per line. */
export const conflictMessage = (files: string[]): string => ["The update from the base branch hit conflicts in these files:", ...files, "Resolve them and tell me what you chose."].join("\n");

export function ConflictList({ files, canAsk, canUndo, busy, onAsk, onUndo }: { files: string[]; canAsk: boolean; canUndo: boolean; busy: boolean; onAsk: () => void; onUndo: () => void }) {
  return (
    <div className="flex flex-col gap-2" role="group" aria-label={i18n._({ id: "Update conflicts", message: "Update conflicts" })}>
      <p className="text-supporting">{i18n._({ id: "The update hit conflicts in these files:", message: "The update hit conflicts in these files:" })}</p>
      <ul className="flex flex-col gap-1">{files.map((file) => <li key={file}><code className="text-supporting">{file}</code></li>)}</ul>
      <div className="flex flex-wrap gap-2">
        {canAsk ? <Button size="sm" disabled={busy} onClick={onAsk}>{i18n._({ id: "Ask the worker to fix it", message: "Ask the worker to fix it" })}</Button> : null}
        {canUndo ? <Button size="sm" variant="outline" disabled={busy} onClick={onUndo}>{i18n._({ id: "Undo the update", message: "Undo the update" })}</Button> : null}
      </div>
    </div>
  );
}
