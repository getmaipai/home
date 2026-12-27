// What going back would change, shown before it is done. The same body for a Code session's Undo and a project worktree's.
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { DialogFooter } from "@maipai/ui/src/ui/dialog";

export type UndoChanges = { files: string[]; count: number; available?: boolean; commits?: number };

export function UndoPreview({ queryKey, load, busy, onConfirm, onCancel, errorLine }: { queryKey: string[]; load: () => Promise<UndoChanges>; busy: boolean; onConfirm: () => void; onCancel: () => void; errorLine: (error: unknown) => string }) {
  const found = useQuery({ queryKey: ["undo-preview", ...queryKey], queryFn: load, retry: false, staleTime: 0, gcTime: 0 });
  const data = found.data;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {found.isError ? <p className="text-body" role="alert">{errorLine(found.error)}</p> : !data ? <p className="text-body text-muted-foreground" role="status">{i18n._({ id: "Looking at what would change…", message: "Looking at what would change…" })}</p> : data.available === false ? (
        <p className="text-body">{i18n._({ id: "The engine cannot list the files. Going back replaces the files in this session's folder.", message: "The engine cannot list the files. Going back replaces the files in this session's folder." })}</p>
      ) : (
        <>
          <p className="text-body">{data.count === 0 ? i18n._({ id: "No files would change.", message: "No files would change." }) : i18n._({ id: "{count, plural, one {# file would change} other {# files would change}}", message: "{count, plural, one {# file would change} other {# files would change}}", values: { count: data.count } })}</p>
          {data.files.length > 0 ? <ul className="max-h-48 overflow-y-auto font-mono text-supporting">{data.files.map((file) => <li key={file} className="break-all">{file}</li>)}</ul> : null}
          {data.count > data.files.length ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "And {count} more.", message: "And {count} more.", values: { count: data.count - data.files.length } })}</p> : null}
          {data.commits ? <p className="text-body">{i18n._({ id: "{count, plural, one {# later commit would be undone.} other {# later commits would be undone.}}", message: "{count, plural, one {# later commit would be undone.} other {# later commits would be undone.}}", values: { count: data.commits } })}</p> : null}
        </>
      )}
      <p className="text-supporting text-muted-foreground">{i18n._({ id: "What is there now is saved first, as \"Before going back\".", message: "What is there now is saved first, as \"Before going back\"." })}</p>
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
        <Button disabled={!data || found.isError || busy} onClick={onConfirm}>{i18n._({ id: "Go back", message: "Go back" })}</Button>
      </DialogFooter>
    </div>
  );
}
