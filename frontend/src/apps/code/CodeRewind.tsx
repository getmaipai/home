// CODE-REWIND-03: rewind and fork in a coding chat. A quiet pair of actions beside a person's own message (Go back to here, Branch from here), each behind a
// confirm Dialog; the marker row a rewind leaves, with Undo. Kit parts as they ship (rules 9 and 9b): Dialog, Button, TooltipIconButton, no className on them.
import { i18n } from "@lingui/core";
import { useContext, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionBarMorePrimitive, useAui, useAuiState, type ThreadMessageLike } from "@assistant-ui/react";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { getIcon } from "@maipai/ui/src/icons";
import type { CodeMessage } from "./codeApi";
import { rewindApi, type RewindPreview } from "./codeRewindApi";
import { CODE_SESSIONS_KEY } from "./NewSession";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { saveDraft } from "@/apps/chat/draftStore";

const GoBackIcon = getIcon("rotate-ccw");
const BranchIcon = getIcon("git-branch");
const LIST_CAP = 20;

type RewindPart = { type: "rewind"; from_seq: number; to_seq: number; undo_of?: string };
const rewindPartOf = (m: CodeMessage): RewindPart | undefined => m.parts.find((p) => (p.type as string) === "rewind") as unknown as RewindPart | undefined;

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
  const personId = useContext(WakeWordPersonContext)?.id;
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
      ? rewindApi.rewind(sessionId, messageId, true).then((done) => { refresh(); try { aui.composer.setText(done.prefill); } catch { /* the composer is not mounted: the words stay in the thread */ } })
      : rewindApi.fork(sessionId, messageId, true).then((done) => { refresh(); if (done.prefill) saveDraft(personId, `code-${done.session_id}`, done.prefill); navigate(`/apps/code/${done.session_id}`); });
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

export const REWIND_EVENT = "maipai:code-rewind";
type RewindAsk = { sessionId: string; messageId: string; kind: Kind };

/** Mounted once beside the thread: opens the confirm Dialog when a message menu item asks (the menu closes on select, so the Dialog cannot live inside it). */
export function RewindHost({ sessionId }: { sessionId: string }) {
  const [ask, setAsk] = useState<RewindAsk | null>(null);
  useEffect(() => {
    setAsk(null); // a Dialog asked in one session never shows for another
    const on = (e: Event) => { const d = (e as CustomEvent<RewindAsk>).detail; if (d?.sessionId === sessionId) setAsk(d); };
    window.addEventListener(REWIND_EVENT, on);
    return () => window.removeEventListener(REWIND_EVENT, on);
  }, [sessionId]);
  return ask && ask.sessionId === sessionId ? <RewindDialog sessionId={sessionId} messageId={ask.messageId} kind={ask.kind} onClose={() => setAsk(null)} /> : null;
}

// The kit's own menu item look, the same string the kit gives its Export item (no size, padding or text class of Home's own).
// eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
const ITEM = "aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 outline-none select-none";

/** The "..." menu on the person's own message (the kit's UserMoreItems slot): the two actions, acting on that message.
 * The hub is asked once per menu opening (preview, read only); a refusal (a session on the person's own computer, a turn running) disables both and shows the hub's sentence. */
export function CodeRewindItems({ sessionId }: { sessionId: string }) {
  const userId = useAuiState((s) => (s.message.role === "user" ? s.message.id : undefined));
  const check = useQuery({ queryKey: ["code-rewind-check", sessionId, userId], queryFn: () => rewindApi.preview(sessionId, userId!), enabled: userId !== undefined, retry: false, gcTime: 0, staleTime: 0 });
  if (userId === undefined) return null;
  const refused = check.isError ? lineOf(check.error, i18n._({ id: "Home could not check this message. Try again.", message: "Home could not check this message. Try again." })) : null;
  const ask = (kind: Kind) => window.dispatchEvent(new CustomEvent<RewindAsk>(REWIND_EVENT, { detail: { sessionId, messageId: userId, kind } }));
  return <>
    <ActionBarMorePrimitive.Item className={ITEM} disabled={!check.isSuccess} onSelect={() => ask("rewind")}>
      <GoBackIcon className="size-4" />{i18n._({ id: "Go back to here", message: "Go back to here" })}</ActionBarMorePrimitive.Item>
    <ActionBarMorePrimitive.Item className={ITEM} disabled={!check.isSuccess} onSelect={() => ask("fork")}>
      <BranchIcon className="size-4" />{i18n._({ id: "Branch from here", message: "Branch from here" })}</ActionBarMorePrimitive.Item>
    {refused ? <p role="note" className="max-w-64 px-2.5 py-1 text-supporting text-muted-foreground">{refused}</p> : null}
  </>;
}

/** True on a turn the thread went back past (the hub's own marker names the range): the thread slot draws the kit's Badge for it. */
export const useIsRewound = (): boolean => useAuiState((s) => s.message.metadata?.custom?.rewound === true);

/** The turns inside an active rewind (from the marker's range, until it is undone) carry `rewound` in their metadata. */
export function markRewound(rows: ThreadMessageLike[], all: readonly CodeMessage[]): ThreadMessageLike[] {
  const ranges = all.flatMap((m) => { const part = rewindPartOf(m); return part && part.undo_of === undefined && !all.some((x) => rewindPartOf(x)?.undo_of === m.id) ? [{ from: part.from_seq, to: m.seq }] : []; });
  if (ranges.length === 0) return rows;
  const seqOf = new Map(all.map((m) => [m.id, m.seq]));
  return rows.map((r) => {
    const seq = seqOf.get(r.id?.split("~")[0] ?? "");
    return seq !== undefined && ranges.some((x) => seq >= x.from && seq < x.to) ? { ...r, metadata: { ...r.metadata, custom: { ...r.metadata?.custom, rewound: true } } } : r;
  });
}
