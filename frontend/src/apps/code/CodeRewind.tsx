// CODE-REWIND-03: rewind and fork in a coding chat. A quiet pair of actions beside a person's own message (Go back to here, Branch from here), each behind a
// confirm Dialog; the marker row a rewind leaves, with Undo. Kit parts as they ship (rules 9 and 9b): Dialog, Button, TooltipIconButton, no className on them.
import { i18n } from "@lingui/core";
import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAui, useAuiState, type ThreadMessageLike } from "@assistant-ui/react";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { TooltipIconButton } from "@maipai/ui/src/elements/tooltip-icon-button";
import { getIcon } from "@maipai/ui/src/icons";
import type { CodeMessage, CodeSession } from "./codeApi";
import { rewindApi, type RewindPreview } from "./codeRewindApi";
import { CODE_SESSIONS_KEY } from "./NewSession";

const GoBackIcon = getIcon("rotate-ccw");
const BranchIcon = getIcon("git-branch");
const LIST_CAP = 20;

type RewindPart = { type: "rewind"; from_seq: number; to_seq: number; undo_of?: string };
const rewindPartOf = (m: CodeMessage): RewindPart | undefined => m.parts.find((p) => (p.type as string) === "rewind") as unknown as RewindPart | undefined;

/** A session on a person's own computer has no restore points the hub can use; the hub refuses it, so the actions are not offered. */
export const rewindSupported = (session: Pick<CodeSession, "environment_id">): boolean => session.environment_id?.startsWith("cenv-pc") !== true;

const lineOf = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback);

/** Turns a rewind marker (a system message) into its thread row; false when the message is not a marker. A marker that was undone draws nothing; the undo marker says so. */
export function pushRewindRow(out: ThreadMessageLike[], m: CodeMessage, all: readonly CodeMessage[]): boolean {
  const part = rewindPartOf(m);
  if (!part) return false;
  const undone = all.some((x) => rewindPartOf(x)?.undo_of === m.id);
  if (part.undo_of === undefined && undone) return true;
  const canUndo = part.undo_of === undefined && !all.some((x) => x.role === "user" && x.seq > m.seq);
  out.push({ id: m.id, role: "assistant", createdAt: new Date(m.created_at), content: [{ type: "tool-call", toolCallId: `${m.id}:rewind`, toolName: "rewind", args: { markerId: m.id, undoOf: part.undo_of ?? null, canUndo }, result: {} }], metadata: { custom: { author: "system" } }, status: { type: "complete", reason: "stop" } });
  return true;
}

function useRefresh(sessionId: string) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["code-messages", sessionId] });
    void queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] });
    void queryClient.invalidateQueries({ queryKey: CODE_SESSIONS_KEY });
  };
}

/** The line a rewind leaves in the thread: what happened, and Undo while undoing is still possible. */
export function RewindMarker({ sessionId, markerId, undoOf, canUndo }: { sessionId: string; markerId: string; undoOf: string | null; canUndo: boolean }) {
  const refresh = useRefresh(sessionId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (undoOf !== null) return <p role="status" data-slot="code-rewind-marker" className="text-body text-muted-foreground">{i18n._({ id: "Rewind undone. The chat and the files are back.", message: "Rewind undone. The chat and the files are back." })}</p>;
  return <div data-slot="code-rewind-marker" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body text-muted-foreground">
    <p role="status">{i18n._({ id: "Rewound to an earlier message. Files and chat went back together.", message: "Rewound to an earlier message. Files and chat went back together." })}</p>
    {canUndo ? <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => {
      setBusy(true); setProblem(null);
      void rewindApi.undo(sessionId, markerId, true).then(refresh).catch((e: unknown) => setProblem(lineOf(e, i18n._({ id: "The rewind was not undone. Try again.", message: "The rewind was not undone. Try again." })))).finally(() => setBusy(false));
    }}>{i18n._({ id: "Undo", message: "Undo" })}</Button> : null}
    {problem ? <p role="alert" className="basis-full">{problem}</p> : null}
  </div>;
}

type Kind = "rewind" | "fork";
type Phase = { at: "loading" } | { at: "ready"; preview: RewindPreview | null } | { at: "refused"; text: string };

function RewindDialog({ sessionId, messageId, kind, onClose }: { sessionId: string; messageId: string; kind: Kind; onClose: () => void }) {
  const navigate = useNavigate();
  const aui = useAui();
  const refresh = useRefresh(sessionId);
  const [phase, setPhase] = useState<Phase>(kind === "rewind" ? { at: "loading" } : { at: "ready", preview: null });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (kind !== "rewind") return;
    let live = true;
    rewindApi.preview(sessionId, messageId).then((preview) => { if (live) setPhase({ at: "ready", preview }); }).catch((e: unknown) => { if (live) setPhase({ at: "refused", text: lineOf(e, i18n._({ id: "Home could not check which files would change. Try again.", message: "Home could not check which files would change. Try again." })) }); });
    return () => { live = false; };
  }, [sessionId, messageId, kind]);

  const confirm = () => {
    setBusy(true); setProblem(null);
    const work = kind === "rewind"
      ? rewindApi.rewind(sessionId, messageId, true).then((done) => { refresh(); try { aui.composer().setText(done.prefill); } catch { /* the composer is not mounted: the words stay in the thread */ } })
      : rewindApi.fork(sessionId, messageId, true).then((done) => { refresh(); navigate(`/apps/code/${done.session_id}`); });
    void work.then(onClose).catch((e: unknown) => setProblem(lineOf(e, i18n._({ id: "That did not work. Nothing was changed. Try again.", message: "That did not work. Nothing was changed. Try again." })))).finally(() => setBusy(false));
  };

  const preview = phase.at === "ready" ? phase.preview : null;
  const shown = preview ? preview.files.slice(0, LIST_CAP) : [];
  const more = preview ? Math.max(0, preview.count - shown.length) : 0;
  const title = kind === "rewind" ? i18n._({ id: "Go back to here?", message: "Go back to here?" }) : i18n._({ id: "Branch from here?", message: "Branch from here?" });
  const lead = kind === "rewind"
    ? i18n._({ id: "The chat and your files go back to how they were before this message. Later turns stay in the thread, marked as rewound. You can undo this.", message: "The chat and your files go back to how they were before this message. Later turns stay in the thread, marked as rewound. You can undo this." })
    : i18n._({ id: "A new chat starts from before this message, with the files as they were then. This chat stays as it is. The new chat starts in Ask mode.", message: "A new chat starts from before this message, with the files as they were then. This chat stays as it is. The new chat starts in Ask mode." });

  return <>
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{phase.at === "refused" ? phase.text : lead}</DialogDescription>
      </DialogHeader>
      {phase.at === "loading" ? <p role="status" className="text-supporting text-muted-foreground">{i18n._({ id: "Checking which files would change", message: "Checking which files would change" })}</p> : null}
      {phase.at === "refused" ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "Nothing was changed. Close this and try again once that is sorted out.", message: "Nothing was changed. Close this and try again once that is sorted out." })}</p> : null}
      {preview && preview.thread_only ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "No files change. Only the chat goes back.", message: "No files change. Only the chat goes back." })}</p> : null}
      {preview && !preview.thread_only ? <div className="flex flex-col gap-1">
        <p className="text-supporting text-muted-foreground">{preview.count === 1 ? i18n._({ id: "1 file will change:", message: "1 file will change:" }) : i18n._({ id: "{count} files will change:", message: "{count} files will change:", values: { count: preview.count } })}</p>
        <ul className="flex max-h-48 flex-col gap-0.5 overflow-y-auto font-mono text-supporting">{shown.map((f) => <li key={f} className="break-all">{f}</li>)}</ul>
        {more > 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "and {more} more", message: "and {more} more", values: { more } })}</p> : null}
      </div> : null}
      {problem ? <p role="alert" className="text-supporting text-muted-foreground">{problem}</p> : null}
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>{phase.at === "refused" ? i18n._({ id: "Close", message: "Close" }) : i18n._({ id: "Cancel", message: "Cancel" })}</Button>
        {phase.at === "ready" ? <Button type="button" disabled={busy} onClick={confirm}>{kind === "rewind" ? i18n._({ id: "Go back", message: "Go back" }) : i18n._({ id: "Branch", message: "Branch" })}</Button> : null}
      </DialogFooter>
    </DialogContent>
    </Dialog>
  </>;
}

/** Where the two actions sit: just left of the bubble, shown on hover or focus (always on a touch screen). It draws no kit part of its own; it only places what it is given. */
function ActionRow({ children }: { children: ReactNode }) {
  return <div data-slot="code-rewind-actions" className="absolute end-full top-0 flex pe-1 opacity-0 transition-opacity peer-hover:opacity-100 hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">{children}</div>;
}

/** Beside a person's own message: two quiet icon actions that show on hover or focus (always on a touch screen). Rendered by the thread's per-message slot. */
export function CodeRewindActions({ session }: { session: Pick<CodeSession, "id" | "environment_id"> }) {
  const role = useAuiState((s) => s.message.role);
  const messageId = useAuiState((s) => s.message.id);
  const [open, setOpen] = useState<Kind | null>(null);
  if (role !== "user" || !rewindSupported(session)) return null;
  return <>
    <ActionRow>
      <TooltipIconButton tooltip={i18n._({ id: "Go back to here", message: "Go back to here" })} onClick={() => setOpen("rewind")}><GoBackIcon /></TooltipIconButton>
      <TooltipIconButton tooltip={i18n._({ id: "Branch from here", message: "Branch from here" })} onClick={() => setOpen("fork")}><BranchIcon /></TooltipIconButton>
    </ActionRow>
    {open ? <RewindDialog sessionId={session.id} messageId={messageId} kind={open} onClose={() => setOpen(null)} /> : null}
  </>;
}
