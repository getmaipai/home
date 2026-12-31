// One worktree of a project: its branch, the session working in it, what changed, and the hub's own actions on it (checkpoint, undo to a checkpoint, commit, push, finish).
// Every action is one call to /api/code/projects; the hub refuses in a plain sentence and that sentence is shown as sent.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { getIcon } from "@maipai/ui/src/icons";
import { UndoPreview } from "@/apps/code/UndoPreview";
import { codeApi } from "@/apps/code/codeApi";
import { safeHttps, stateWord } from "@/apps/code/pullRequestShared";
import { refusal, sentenceOf } from "./projectErrors";
import { projectsApi, type SyncUpdateWire } from "./projectsApi";
import { useWorktreeSync, type ProjectWorktree } from "./projectsData";
import { ConflictList, conflictMessage, syncFact } from "./WorktreeSync";

const BranchIcon = getIcon("git-branch");
const filesLine = (count: number): string => i18n._({ id: "{count, plural, one {# file changed} other {# files changed}}", message: "{count, plural, one {# file changed} other {# files changed}}", values: { count } });
type Dialogs = "commit" | "push" | "undo" | "update" | null;

export function WorktreeRow({ projectId, tree }: { projectId: string; tree: ProjectWorktree }) {
  const client = useQueryClient();
  const live = tree.exists && tree.state !== "removed";
  const changes = useQuery({ queryKey: ["projects", projectId, "worktrees", tree.id, "changes"], queryFn: () => projectsApi.changes(projectId, tree.id), enabled: live, retry: false });
  const sync = useWorktreeSync(projectId, tree.id, live);
  const [fetchRefused, setFetchRefused] = useState(false);
  const [conflict, setConflict] = useState<SyncUpdateWire | null>(null);
  const [open, setOpen] = useState<Dialogs>(null);
  const [message, setMessage] = useState("");
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: async (run: () => Promise<string>) => run(),
    onSuccess: async (said) => { setNote(said); setOpen(null); setPicked(null); setFetchRefused(false); setMessage(""); await client.invalidateQueries({ queryKey: ["projects", projectId] }); },
  });
  const run = (work: () => Promise<string>) => act.mutate(work);
  const files = changes.data ? changes.data.files.length : tree.sessionChanges?.files ?? null;
  const conflictFiles = sync && sync.conflict_files.length > 0 ? sync.conflict_files : conflict?.files ?? [];
  const waiting = Boolean(sync?.in_progress) || (conflict !== null && !conflict.aborted);
  const fact = syncFact(sync);
  const update = (viaRemote = true) => run(async () => {
    const fetched = viaRemote && sync?.has_remote === true;
    if (fetched) { try { await projectsApi.syncFetch(projectId, tree.id); } catch (error) { setFetchRefused(true); throw error; } }
    const done = await projectsApi.syncUpdate(projectId, tree.id, { source: fetched ? "remote" : "base", keep_conflicts: true });
    setConflict(done.result === "conflicts" ? done : null);
    if (done.result === "conflicts") return i18n._({ id: "The update stopped on conflicts. Choose what happens next.", message: "The update stopped on conflicts. Choose what happens next." });
    return done.result === "already_up_to_date" ? i18n._({ id: "Already up to date with the base branch.", message: "Already up to date with the base branch." }) : i18n._({ id: "Updated from the base branch.", message: "Updated from the base branch." });
  });
  const askWorker = () => { if (tree.session_id) { const id = tree.session_id; run(async () => { await codeApi.send(id, conflictMessage(conflictFiles)); return i18n._({ id: "Sent the conflicting files to the worker.", message: "Sent the conflicting files to the worker." }); }); } };
  const undoUpdate = () => run(async () => { await projectsApi.syncAbort(projectId, tree.id); setConflict(null); return i18n._({ id: "Undid the update. The worktree is as it was.", message: "Undid the update. The worktree is as it was." }); });
  const close = () => { setOpen(null); setPicked(null); setFetchRefused(false); act.reset(); };
  const point = tree.checkpoints.find((c) => c.id === picked);

  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2"><BranchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden /><code className="truncate text-supporting">{tree.branch}</code>
          {tree.state === "finished" ? <Badge variant="outline">{i18n._({ id: "Finished", message: "Finished" })}</Badge> : null}
          {tree.pushed_at ? <Badge variant="outline">{i18n._({ id: "Pushed", message: "Pushed" })}</Badge> : null}
          {tree.pullRequest ? <Badge variant="outline" asChild={!!safeHttps(tree.pullRequest.url)}>{safeHttps(tree.pullRequest.url) ? <a href={tree.pullRequest.url} target="_blank" rel="noopener noreferrer">{stateWord(tree.pullRequest)}</a> : stateWord(tree.pullRequest)}</Badge> : null}</span>
        <span className="text-supporting text-muted-foreground">{fact ? <span>{fact}</span> : null}{fact && files !== null ? " · " : ""}{files === null ? "" : filesLine(files)}{changes.data && (changes.data.additions > 0 || changes.data.deletions > 0) ? ` · +${changes.data.additions} -${changes.data.deletions}` : ""}</span>
      </div>
      {tree.title ? <span className="text-supporting text-muted-foreground">{tree.title}</span> : null}
      {live ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => run(async () => { await projectsApi.checkpoint(projectId, tree.id); return i18n._({ id: "Checkpoint saved.", message: "Checkpoint saved." }); })}>{i18n._({ id: "Checkpoint", message: "Checkpoint" })}</Button>
          {tree.checkpoints.length > 0 ? <Button size="sm" variant="outline" onClick={() => setOpen("undo")}>{i18n._({ id: "Undo to checkpoint", message: "Undo to checkpoint" })}</Button> : null}
          <Button size="sm" variant="outline" onClick={() => setOpen("commit")}>{i18n._({ id: "Commit", message: "Commit" })}</Button>
          {waiting ? null : <Button size="sm" variant="outline" onClick={() => setOpen("update")}>{i18n._({ id: "Update", message: "Update" })}</Button>}
          <Button size="sm" variant="outline" onClick={() => setOpen("push")}>{i18n._({ id: "Push", message: "Push" })}</Button>
          {tree.state === "active" ? <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => run(async () => { await projectsApi.finish(projectId, tree.id); return i18n._({ id: "Marked finished. Clean up removes it when nothing is left uncommitted.", message: "Marked finished. Clean up removes it when nothing is left uncommitted." }); })}>{i18n._({ id: "Finish", message: "Finish" })}</Button> : null}
        </div>
      ) : <p className="text-supporting text-muted-foreground">{i18n._({ id: "This worktree's folder is not on this hub, so there is nothing to change here.", message: "This worktree's folder is not on this hub, so there is nothing to change here." })}</p>}
      {live && waiting && conflictFiles.length > 0 ? <ConflictList files={conflictFiles} canAsk={Boolean(tree.session_id)} canUndo busy={act.isPending} onAsk={askWorker} onUndo={undoUpdate} /> : null}
      {note ? <p className="text-supporting" role="status">{note}</p> : null}
      {!open ? refusal(act.error) : null}

      <Dialog open={open === "commit"} onOpenChange={(next) => { if (!next) close(); }}><DialogContent>
        <DialogHeader><DialogTitle>{i18n._({ id: "Commit this worktree", message: "Commit this worktree" })}</DialogTitle><DialogDescription>{i18n._({ id: "Everything changed in this worktree goes into one commit on its own branch. Your own checkout does not move.", message: "Everything changed in this worktree goes into one commit on its own branch. Your own checkout does not move." })}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-2"><Label htmlFor={`commit-${tree.id}`}>{i18n._({ id: "Commit message", message: "Commit message" })}</Label><Input id={`commit-${tree.id}`} value={message} onChange={(event) => setMessage(event.target.value)} /></div>
        {refusal(act.error)}
        <DialogFooter><Button variant="ghost" onClick={close}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
          <Button disabled={message.trim() === "" || act.isPending} onClick={() => run(async () => { const made = await projectsApi.commit(projectId, tree.id, message.trim()); return i18n._({ id: "Committed {sha}.", message: "Committed {sha}.", values: { sha: made.sha.slice(0, 7) } }); })}>{i18n._({ id: "Commit changes", message: "Commit changes" })}</Button></DialogFooter>
      </DialogContent></Dialog>

      <Dialog open={open === "push"} onOpenChange={(next) => { if (!next) close(); }}><DialogContent>
        <DialogHeader><DialogTitle>{i18n._({ id: "Push this branch?", message: "Push this branch?" })}</DialogTitle><DialogDescription>{i18n._({ id: "This sends the branch to the repository's own remote after Home checks it for secrets. It never pushes your main branch and never forces.", message: "This sends the branch to the repository's own remote after Home checks it for secrets. It never pushes your main branch and never forces." })}</DialogDescription></DialogHeader>
        {refusal(act.error)}
        <DialogFooter><Button variant="ghost" onClick={close}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
          <Button disabled={act.isPending} onClick={() => run(async () => { await projectsApi.push(projectId, tree.id); return i18n._({ id: "Pushed the branch.", message: "Pushed the branch." }); })}>{i18n._({ id: "Push branch", message: "Push branch" })}</Button></DialogFooter>
      </DialogContent></Dialog>

      <Dialog open={open === "update"} onOpenChange={(next) => { if (!next) close(); }}><DialogContent>
        <DialogHeader><DialogTitle>{i18n._({ id: "Update this branch?", message: "Update this branch?" })}</DialogTitle><DialogDescription>{i18n._({ id: "This fetches the base branch from the repository's own remote, then merges it into this branch. If files conflict you choose what happens next. Your own checkout does not move.", message: "This fetches the base branch from the repository's own remote, then merges it into this branch. If files conflict you choose what happens next. Your own checkout does not move." })}</DialogDescription></DialogHeader>
        {refusal(act.error)}
        <DialogFooter><Button variant="ghost" onClick={close}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
          {fetchRefused ? <Button variant="outline" disabled={act.isPending} onClick={() => update(false)}>{i18n._({ id: "Update from the copy on this hub", message: "Update from the copy on this hub" })}</Button> : null}
          <Button disabled={act.isPending} onClick={() => update()}>{i18n._({ id: "Update branch", message: "Update branch" })}</Button></DialogFooter>
      </DialogContent></Dialog>

      <Dialog open={open === "undo"} onOpenChange={(next) => { if (!next) close(); }}><DialogContent>
        <DialogHeader><DialogTitle>{i18n._({ id: "Go back to a checkpoint", message: "Go back to a checkpoint" })}</DialogTitle><DialogDescription>{i18n._({ id: "Files, new files and the branch go back to how the checkpoint held them. Commits made after it are undone.", message: "Files, new files and the branch go back to how the checkpoint held them. Commits made after it are undone." })}</DialogDescription></DialogHeader>
        {point ? (
          <>
            <p className="text-body font-medium">{point.label}</p>
            <UndoPreview queryKey={[tree.id, point.id]} load={() => projectsApi.undoPreview(projectId, tree.id, point.id)} busy={act.isPending} errorLine={sentenceOf} onCancel={() => { setPicked(null); act.reset(); }}
              onConfirm={() => run(async () => { await projectsApi.undo(projectId, tree.id, point.id); return i18n._({ id: "Went back to {label}.", message: "Went back to {label}.", values: { label: point.label } }); })} />
            {refusal(act.error)}
          </>
        ) : (
          <>
            <div className="flex flex-col gap-2">{[...tree.checkpoints].reverse().map((entry) => (
              <Button key={entry.id} variant="outline" onClick={() => setPicked(entry.id)}>{entry.label} · {filesLine(entry.files)}</Button>))}</div>
            {refusal(act.error)}
            <DialogFooter><Button variant="ghost" onClick={close}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button></DialogFooter>
          </>
        )}
      </DialogContent></Dialog>
    </li>
  );
}
