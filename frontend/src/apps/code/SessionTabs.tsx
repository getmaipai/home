// CODE-APP-01: the tabs of the session's right pane: Changes, Files, Activity, Plan. Changes and Files read the workspace through the hub (a diff of the
// committed branch against its base, the file tree, one text file); ActivityTab.tsx is the session record; Plan reads the plan.
import { i18n } from "@lingui/core";
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatRelative } from "@/lib/format";
import { CodeDiff } from "@maipai/ui/src/elements/code-diff";
import { CodeView } from "@maipai/ui/src/elements/code-view";
import { Confirmation } from "@maipai/ui/src/elements/confirmation";
import { FileTree, type FileTreeNode } from "@maipai/ui/src/elements/file-tree";
import { Button } from "@maipai/ui/src/ui/button";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { codeErrorLine } from "./codeShared";
import { codeApi, type CodeContext, type CodeStorage, type CodeSession, type ProjectNoteView } from "./codeApi";
import { ApplyBar } from "./ApplyBar";
import { ToggleGroup, ToggleGroupItem } from "@maipai/ui/src/ui/toggle-group";
import { useLineComment } from "./LineComment";
import { ContextRing } from "./ContextRing";
import { ReviewComments, reviewLineNote, useReviewComments } from "./ReviewComments"; // CODE-PR-08
import { MeasureLedger } from "./MeasureLedger";
import { PullRequestChecks } from "./PullRequestChecks";
import { Stack } from "./layout";
import { checkpointLine, contextFraction, fileTreeOf, languageOf, parseDiff, repoLine, type SessionActivity } from "./codeTranscript";

const empty = (icon: string, text: string) => <EmptyState icon={icon} text={text} />;

export function ChangesTab({ session, activity, context, storage, onUndo, onPush, onPullRequest, busy, selectedPath }: { session: CodeSession; context: CodeContext | undefined; /** CODE-09 usage ring: the person's storage cap in use; absent when it cannot be read (a minor, an error). */ storage?: CodeStorage | undefined; activity: SessionActivity; onUndo: (checkpointId: string) => void; onPush: () => void; onPullRequest: () => void; busy: boolean; /** The file a row of the transcript's strip pointed at, shown first. */ selectedPath?: string | null }) {
  const [confirming, setConfirming] = useState<"push" | "pr" | null>(null);
  const [openPath, setOpenPath] = useState<string | null | undefined>(undefined);
  const comment = useLineComment(session);
  const reviews = useReviewComments(session);
  const lineNote = reviewLineNote(reviews);
  // Restore points are what "since my last message" is read from, so the switch shows only where there are some.
  const [scope, setScope] = useState<"all" | "last_message">("all");
  const canScope = (session.checkpoints?.length ?? 0) > 0;
  const recent = canScope && scope === "last_message";
  const changes = useQuery({ queryKey: ["code-changes", session.id, session.last_activity_at, recent], queryFn: () => codeApi.changes(session.id, recent ? "last_message" : undefined), retry: false });
  const { files, additions, deletions } = session.changes;
  const hosted = session.repo.kind === "github" || session.repo.kind === "gitea";
  const byFile = parseDiff(changes.data?.diff ?? "");
  const listed = changes.data?.available ? changes.data.files : recent ? [] : activity.files.map((path) => ({ path, additions: 0, deletions: 0, binary: false }));
  // A file opened from the transcript leads the list, so the person lands on it.
  const ordered = selectedPath ? [...listed].sort((a, b) => (a.path === selectedPath ? -1 : b.path === selectedPath ? 1 : 0)) : listed;
  const ask = (what: "push" | "pr", label: string, run: () => void): ReactNode => confirming === what
    ? <span className="flex items-center gap-2"><Button size="sm" disabled={busy} onClick={() => { setConfirming(null); run(); }}>{i18n._({ id: "Confirm", message: "Confirm" })}</Button><Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button></span>
    : <Button size="sm" variant="outline" disabled={busy || files === 0} onClick={() => setConfirming(what)}>{label}</Button>;
  return <Stack data-slot="code-changes">
    {comment.review}
    {comment.dialog}
    {session.repo.kind === "hub_folder" ? <ApplyBar sessionId={session.id} busy={busy} /> : null}
    <h3 className="text-body font-semibold">{i18n._({ id: "Changes", message: "Changes" })}</h3>
    {canScope ? <ToggleGroup type="single" variant="outline" size="sm" aria-label={i18n._({ id: "Which changes to show", message: "Which changes to show" })} value={scope} onValueChange={(next) => { if (next) { setScope(next as "all" | "last_message"); setOpenPath(undefined); } }}>
      <ToggleGroupItem value="all">{i18n._({ id: "All changes", message: "All changes" })}</ToggleGroupItem>
      <ToggleGroupItem value="last_message">{i18n._({ id: "Since my last message", message: "Since my last message" })}</ToggleGroupItem>
    </ToggleGroup> : null}
    {recent ? <p className="text-body text-muted-foreground">{!changes.data ? "" : !changes.data.available ? i18n._({ id: "This shows when the agent finishes. Switch to All changes to look now.", message: "This shows when the agent finishes. Switch to All changes to look now." }) : listed.length === 0 ? i18n._({ id: "Your last message changed no files.", message: "Your last message changed no files." }) : i18n._({ id: "{count, plural, one {# file changed} other {# files changed}}", message: "{count, plural, one {# file changed} other {# files changed}}", values: { count: listed.length } })}</p> : <p className="text-body text-muted-foreground">{files === 0 && listed.length === 0 ? i18n._({ id: "No changes yet.", message: "No changes yet." }) : (files || listed.length) === 1 ? i18n._({ id: "1 file changed, +{additions} -{deletions}", message: "1 file changed, +{additions} -{deletions}", values: { additions, deletions } }) : i18n._({ id: "{files} files changed, +{additions} -{deletions}", message: "{files} files changed, +{additions} -{deletions}", values: { files: files || listed.length, additions, deletions } })}</p>}
    {changes.isError ? <ErrorState title={codeErrorLine(changes.error, i18n._({ id: "Could not read the changes. Check that the session is still running, then try again.", message: "Could not read the changes. Check that the session is still running, then try again." }))} retrying={changes.isFetching} onRetry={() => void changes.refetch()} layout="inline" /> : null}
    <ul className="flex flex-col" data-slot="code-changed-files">
      {ordered.map((file) => {
        const lines = byFile[file.path];
        const expanded = (openPath === undefined ? ordered[0]?.path : openPath) === file.path;
        return <li key={file.path} className="border-b border-border last:border-b-0">
          <Button type="button" variant="ghost" aria-expanded={expanded} disabled={file.binary || !lines || lines.length === 0} onClick={() => setOpenPath(expanded ? null : file.path)}>
            <span className="min-w-0 flex-1 truncate text-start font-mono">{file.path}{file.binary ? ` (${i18n._({ id: "binary file", message: "binary file" })})` : ""}</span>
            {changes.data?.available ? <span className="shrink-0 tabular-nums"><span className="text-[color:var(--pro-add,var(--muted-foreground))]">+{file.additions}</span> <span className="text-[color:var(--pro-del,var(--muted-foreground))]">-{file.deletions}</span></span> : null}
          </Button>
          {expanded && lines ? <div className="pb-2"><CodeDiff wrap filename={file.path} additions={file.additions} deletions={file.deletions} lines={lines} compareLabel={recent ? i18n._({ id: "since your last message", message: "since your last message" }) : i18n._({ id: "vs {branch}", message: "vs {branch}", values: { branch: session.repo.base_branch } })} onLineComment={comment.onLineComment} commentLabel={comment.commentLabel} renderLineNote={lineNote} /><ReviewComments data={reviews} path={file.path} lines={lines} /></div> : null}
        </li>;
      })}
    </ul>
    {changes.data?.truncated ? <p className="text-body text-muted-foreground">{i18n._({ id: "The diff is long, so only the first part is shown.", message: "The diff is long, so only the first part is shown." })}</p> : null}
    {hosted ? <div className="flex flex-wrap items-center gap-2">
      {ask("push", i18n._({ id: "Push branch", message: "Push branch" }), onPush)}
      {session.pull_request ? null : ask("pr", i18n._({ id: "Open pull request", message: "Open pull request" }), onPullRequest)}
    </div> : null}
    <PullRequestChecks session={session} />
    {(session.checkpoints ?? []).slice().reverse().map((checkpoint) => <div key={checkpoint.id}><Confirmation icon="clock" sentence={checkpointLine(checkpoint.label, checkpoint.files)} undo={{ label: "Undo", action: "undo" }} onUndo={() => onUndo(checkpoint.id)} /></div>)}
    <Stack gap="tight" data-slot="code-environment">
      <h3 className="text-body font-semibold">{i18n._({ id: "Environment", message: "Environment" })}</h3>
      <p className="truncate font-mono text-body text-muted-foreground">{repoLine(session.repo)}</p>
      {session.repo.kind !== "none" ? <p className="truncate font-mono text-body text-muted-foreground">{session.repo.base_branch}</p> : null}
    </Stack>
    {/* A ring at "<1%" is filler: Context and Storage show only when they are filling up (the footer carries the quiet figure). */}
    {context && (contextFraction(context.used_tokens, context.window_tokens) ?? 0) >= 0.65 ? <Stack gap="tight" data-slot="code-context-block">
      <h3 className="text-body font-semibold">{i18n._({ id: "Context", message: "Context" })}</h3>
      <ContextRing context={context} />
    </Stack> : null}
    {storage && storage.cap_bytes > 0 && storage.held_bytes / storage.cap_bytes >= 0.8 ? <Stack gap="tight" data-slot="code-storage-block">
      <h3 className="text-body font-semibold">{i18n._({ id: "Storage", message: "Storage" })}</h3>
      <ContextRing storage={storage} />
    </Stack> : null}
    {session.mode === "measure_first" ? <MeasureLedger ledger={session.ledger ?? { entries: [] }} notVerified={session.not_verified ?? []} /> : null}
    {session.tests ? <Stack gap="tight" data-slot="code-tests">
      <h3 className="text-body font-semibold">{session.tests.exit === 0 ? i18n._({ id: "Tests passed", message: "Tests passed" }) : i18n._({ id: "Tests failed", message: "Tests failed" })}</h3>
      {session.tests.summary ? <p className="text-body text-muted-foreground">{session.tests.summary}</p> : null}
      <p className="truncate font-mono text-body text-muted-foreground">{session.tests.command}</p>
    </Stack> : null}
  </Stack>;
}

export function FilesTab({ session, activity }: { session: CodeSession; activity: SessionActivity }) {
  const [selected, setSelected] = useState<string | undefined>();
  const tree = useQuery({ queryKey: ["code-tree", session.id, session.last_activity_at], queryFn: () => codeApi.tree(session.id), retry: false });
  const file = useQuery({ queryKey: ["code-file", session.id, selected, session.last_activity_at], queryFn: () => codeApi.file(session.id, selected!), enabled: selected !== undefined, retry: false });
  const nodes: FileTreeNode[] = tree.data && tree.data.entries.length > 0 ? tree.data.entries : fileTreeOf(activity.files);
  if (nodes.length === 0) return empty("file-text", i18n._({ id: "The files in the folder show here.", message: "The files in the folder show here." }));
  return <Stack data-slot="code-files">
    <FileTree nodes={nodes} live selectedPath={selected} onSelect={(path) => setSelected(nodes.find((n) => n.path === path)?.kind === "file" ? path : undefined)} totalAdditions={session.changes.additions} totalDeletions={session.changes.deletions} />
    {tree.data?.truncated ? <p className="text-body text-muted-foreground">{i18n._({ id: "Only the first files are listed.", message: "Only the first files are listed." })}</p> : null}
    {file.isError ? <ErrorState title={codeErrorLine(file.error, i18n._({ id: "Could not open that file. Pick it again, or open another file.", message: "Could not open that file. Pick it again, or open another file." }))} retrying={file.isFetching} onRetry={() => void file.refetch()} layout="inline" /> : null}
    {file.data && selected ? <div><CodeView code={file.data.content} language={languageOf(selected)} filename={selected} /></div> : null}
  </Stack>;
}

/** CODE-UI-04 (AV7): what the agent keeps about this project for its next session, with Undo for the last save and Remove. */
export function NotesTab({ sessionId }: { sessionId: string }) {
  const queryClient = useQueryClient();
  const note = useQuery({ queryKey: ["code-note", sessionId], queryFn: () => codeApi.note(sessionId), retry: false });
  const [problem, setProblem] = useState("");
  async function act(fn: () => Promise<ProjectNoteView>) {
    setProblem("");
    try { queryClient.setQueryData(["code-note", sessionId], await fn()); }
    catch (error) { setProblem(codeErrorLine(error, i18n._({ id: "Could not change the note. Try again.", message: "Could not change the note. Try again." }))); }
  }
  if (note.isError) return <Stack data-slot="code-notes"><ErrorState title={codeErrorLine(note.error, i18n._({ id: "Could not read the project note. Try again.", message: "Could not read the project note. Try again." }))} retrying={note.isFetching} onRetry={() => void note.refetch()} layout="inline" /></Stack>;
  if (!note.data) return null;
  if (!note.data.project) return empty("book-open", i18n._({ id: "A session on a folder or repository can keep notes for next time. This one has neither.", message: "A session on a folder or repository can keep notes for next time. This one has neither." }));
  const saved = note.data.note;
  return <Stack data-slot="code-notes" gap="tight">
    <p className="text-supporting text-muted-foreground">{i18n._({ id: "The agent keeps this note about the project and reads it when a new session starts here.", message: "The agent keeps this note about the project and reads it when a new session starts here." })}</p>
    {saved ? <>
      <p className="text-body whitespace-pre-wrap" data-slot="code-note-text">{saved.text}</p>
      <p className="text-supporting text-muted-foreground">{i18n._({ id: "Saved {ago}", message: "Saved {ago}", values: { ago: formatRelative(saved.updated_at) } })}</p>
      <Stack row gap="tight">
        <Button size="sm" variant="ghost" onClick={() => void act(() => codeApi.noteUndo(sessionId))}>{i18n._({ id: "Undo the last save", message: "Undo the last save" })}</Button>
        <Button size="sm" variant="ghost" onClick={() => void act(() => codeApi.noteRemove(sessionId))}>{i18n._({ id: "Remove", message: "Remove" })}</Button>
      </Stack>
    </> : empty("book-open", i18n._({ id: "No note yet. The agent saves one when it learns something worth keeping about this project.", message: "No note yet. The agent saves one when it learns something worth keeping about this project." }))}
    {problem ? <ErrorState title={problem} retrying={false} layout="inline" /> : null}
  </Stack>;
}
