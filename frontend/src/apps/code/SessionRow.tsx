// CODE-UX-01 and CODE-UI-04: one row of the sessions column: a status dot, the title, where it runs, and one state line ("Needs you", "Working", "Done 4m ago"), with Chat's row menu (Rename, Pin, Archive, Delete), an unread dot and a "Needs you" state. The menu is the
// kit's dropdown at Chat's row size (density compact: one line per item, 192px minimum); the labels, the order and the inline rename follow Chat's thread list. The row's marker rule is `rowMarker` in codeList.ts.
import { i18n } from "@lingui/core";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { getIcon } from "@maipai/ui/src/icons";
import { cn } from "@maipai/ui/src/utils";
import type { CodeSession } from "./codeApi";
import { rowMarker } from "./codeList";
import { newSessionHereHref } from "./newSessionHere";
import { stateWord } from "./codeTranscript";
import { formatRelative } from "@/lib/format";
import type { useSessionActions } from "./sessionActions";

const MoreIcon = getIcon("more-horizontal");
const PlusIcon = getIcon("plus");
const PinIcon = getIcon("pin");
const PinOffIcon = getIcon("pin-off");
const PencilIcon = getIcon("pencil");
const ArchiveIcon = getIcon("archive");
const TrashIcon = getIcon("trash");
const DownloadIcon = getIcon("download");

/** Where a session runs, in the fewest words: the folder's own name or the repository. Nothing for a scratch folder. */
export function whereWords(repo: CodeSession["repo"]): string {
  if (repo.kind === "hub_folder") return (repo.path ?? "").replace(/^projects\//, "").split("/").filter(Boolean).pop() ?? "";
  if (repo.kind === "github" || repo.kind === "gitea") return repo.full_name ?? "";
  return "";
}

/** The state line under the title: what the session is doing now, or when it finished. A ready session says nothing. */
export function stateLine(session: CodeSession, now: Date = new Date()): string {
  if (session.state === "done") return i18n._({ id: "Done {ago}", message: "Done {ago}", values: { ago: formatRelative(session.last_activity_at, now) } });
  if (session.state === "idle" || session.state === "archived") return "";
  return stateWord(session.state);
}

/** The leading status dot: new activity, a pulse while the agent works, the attention colour when it needs you, the problem colour for a stop; a quiet
 *  session has a plain dot that is not a marker. */
function Marker({ session, currentId }: { session: CodeSession; currentId: string | undefined }) {
  const marker = rowMarker(session, currentId);
  if (marker === "needs_you") return <span role="img" aria-label={stateWord("needs_you")} data-slot="code-row-marker" data-marker="needs_you" className="size-2 shrink-0 rounded-full" style={{ background: "var(--status-attention-ink)" }} />;
  if (marker === "unread") return <span role="img" aria-label={i18n._({ id: "New activity", message: "New activity" })} data-slot="code-row-marker" data-marker="unread" className="size-2 shrink-0 rounded-full bg-primary" />;
  if (marker === "working") return <span role="img" aria-label={stateWord(session.state)} data-slot="code-row-marker" data-marker="working" className="size-2 shrink-0 animate-pulse rounded-full motion-reduce:animate-none" style={{ background: "var(--status-progress-ink)" }} />;
  if (marker === "failed") return <span role="img" aria-label={stateWord("failed")} data-slot="code-row-marker" data-marker="failed" className="size-2 shrink-0 rounded-full" style={{ background: "var(--tint-problem-border)" }} />;
  return <span aria-hidden data-slot="code-row-dot" className="size-2 shrink-0 rounded-full" style={{ background: session.state === "done" ? "var(--status-ok)" : "var(--muted-foreground)", opacity: session.state === "done" ? 1 : 0.5 }} />;
}

export function SessionRow({ session, currentId, actions, onOpen, mobile = false, computer }: { computer?: string | undefined; session: CodeSession; currentId: string | undefined; actions: ReturnType<typeof useSessionActions>; onOpen: (id: string) => void; mobile?: boolean }) {
  const navigate = useNavigate();
  const active = session.id === currentId;
  const pinned = Boolean(session.pinned_at);
  const archived = Boolean(session.archived_at);
  const unread = rowMarker(session, currentId) === "unread";
  // CODE-FIX-01: a failed row says why in one plain line and offers Retry; the red dot is off once it is opened or retried.
  const failedLine = session.state === "failed" || session.state === "blocked" ? (session.failure ?? null) : null;
  // W2-H: a session waiting on you says why in one plain supporting line under its title.
  const waitingLine = session.state === "needs_you" ? (session.waiting_reason ?? null) : null;
  const where = [whereWords(session.repo), computer].filter(Boolean).join(" · ");
  const state = stateLine(session);
  // A session that is working or waiting for you is not archived (the hub refuses it too): the item is off, not hidden.
  const mayArchive = archived || !["queued", "starting", "working", "needs_you"].includes(session.state);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(session.title);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const settled = useRef(false);
  const restoreFocus = useRef(false);
  useEffect(() => { if (renaming) { inputRef.current?.focus(); inputRef.current?.select(); } else if (restoreFocus.current) { restoreFocus.current = false; triggerRef.current?.focus(); } }, [renaming]);
  const renameNext = useRef(false);
  const startRename = () => { settled.current = false; setName(session.title); setRenaming(true); };
  // Enter saves, Escape cancels, leaving the field saves (the keys Chat's rename uses). An empty or unchanged name closes without a call; a refused one keeps the field open.
  const finish = (focus: boolean) => { restoreFocus.current = focus; setRenaming(false); };
  const commit = (focus: boolean) => {
    if (settled.current) return;
    settled.current = true;
    const next = name.trim();
    if (!next || next === session.title) { finish(focus); return; }
    void actions.rename(session.id, next).then((ok) => { if (ok) finish(focus); else { settled.current = false; inputRef.current?.focus(); } });
  };
  return <div data-slot="code-session-row" data-active={active ? "" : undefined} data-unread={unread ? "" : undefined} data-archived={archived ? "" : undefined}
    className="group relative flex min-h-12 items-start gap-1 rounded-lg py-1.5 pe-1 transition-colors hover:bg-muted has-focus-visible:bg-muted has-aria-expanded:bg-muted data-active:bg-muted">
    {renaming
      ? <Input ref={inputRef} data-slot="code-session-rename" aria-label={i18n._({ id: "Rename session", message: "Rename session" })} value={name} maxLength={120}
        onChange={(event) => setName(event.target.value)} onBlur={() => commit(false)}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); commit(true); } else if (event.key === "Escape") { event.preventDefault(); if (!settled.current) { settled.current = true; finish(true); } }
        }} />
      : <a href={`/apps/code/${session.id}`} aria-current={active ? "page" : undefined} data-slot="code-session-link" title={session.title}
        onClick={(event) => { if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey) { event.preventDefault(); onOpen(session.id); } }}
        className="flex min-w-0 flex-1 items-start gap-2 rounded-lg px-2.5 text-start text-row outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring">
        <span data-slot="code-row-marker-slot" className="flex h-5 w-2 shrink-0 items-center justify-center"><Marker session={session} currentId={currentId} /></span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1">
            {pinned ? <PinIcon aria-hidden data-slot="code-row-pinned" className="size-3 shrink-0 text-muted-foreground" /> : null}
            <span className={cn("min-w-0 truncate", unread && "font-semibold")}>{session.title}</span>
          </span>
          {where ? <span data-slot="code-row-where" className="min-w-0 truncate text-supporting text-muted-foreground">{where}</span> : null}
          {failedLine ? <span data-slot="code-row-failure" className="line-clamp-2 text-supporting" style={{ color: "var(--status-error)" }}>{failedLine}</span> : null}
          {session.state === "needs_you" ? <span data-slot="code-row-needs-you" className="line-clamp-2 text-supporting" style={{ color: "var(--status-attention-ink)" }}>
            {stateWord("needs_you")}{waitingLine ? <span data-slot="code-row-waiting">{` · ${waitingLine}`}</span> : null}
          </span> : null}
          {!failedLine && session.state !== "needs_you" && state ? <span data-slot="code-row-state" className="min-w-0 truncate text-supporting text-muted-foreground">{state}</span> : null}
        </span>
        {unread ? <span className="sr-only">{i18n._({ id: "New activity", message: "New activity" })}</span> : null}
      </a>}
    {failedLine ? <Button type="button" size="xs" variant="outline" data-slot="code-row-retry" onClick={() => void actions.retry(session.id)}>{i18n._({ id: "Retry", message: "Retry" })}</Button> : null}
    <span data-slot="code-session-more-wrap" className={cn("shrink-0", !mobile && "opacity-0 focus-within:opacity-100 group-hover:opacity-100 group-data-active:opacity-100 has-aria-expanded:opacity-100")}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={triggerRef} variant="ghost" size="icon-xs" data-slot="code-session-more" aria-label={i18n._({ id: "More options for {title}", message: "More options for {title}", values: { title: session.title } })}><MoreIcon aria-hidden /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side={mobile ? "bottom" : "right"} sideOffset={6} density="compact" onCloseAutoFocus={(event) => { if (renameNext.current) { renameNext.current = false; event.preventDefault(); startRename(); } }}>
          <DropdownMenuItem onClick={() => navigate(newSessionHereHref(session.id))}><PlusIcon aria-hidden className="size-4" />{i18n._({ id: "New session here", message: "New session here" })}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => { renameNext.current = true; }}><PencilIcon aria-hidden className="size-4" />{i18n._({ id: "Rename", message: "Rename" })}</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void actions.pin(session.id, !pinned)}>
            {pinned ? <PinOffIcon aria-hidden className="size-4" /> : <PinIcon aria-hidden className="size-4" />}{pinned ? i18n._({ id: "Unpin", message: "Unpin" }) : i18n._({ id: "Pin", message: "Pin" })}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void actions.handoff(session.id)}><DownloadIcon aria-hidden className="size-4" />{i18n._({ id: "Continue on your computer", message: "Continue on your computer" })}</DropdownMenuItem>
          <DropdownMenuItem disabled={!mayArchive} onClick={() => void actions.archive(session.id, !archived)}><ArchiveIcon aria-hidden className="size-4" />{archived ? i18n._({ id: "Unarchive", message: "Unarchive" }) : i18n._({ id: "Archive", message: "Archive" })}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => void actions.remove(session)}><TrashIcon aria-hidden className="size-4" />{i18n._({ id: "Delete", message: "Delete" })}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  </div>;
}
