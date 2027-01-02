"use client";

import { FIND_IN_SESSION_EVENT } from "@/shell/chatSearch/ChatFindInSession";
import { i18n } from "@lingui/core";
// CHAT-HEADER-01: the conversation's own title and actions, in the
// shell header - beside the sidebar trigger (ui-v0.5.35's headerExtra
// slot), never a second row (the owner's own rejected pattern,
// 2026-09-21). Mounted via useHeaderExtra(ChatHeaderBar) from
// ChatPage.tsx; reads everything through chatHeaderData.tsx's
// bridge context, since this renders as Header's own child (FullLayout),
// a sibling of ChatPage's own AssistantRuntimeProvider tree, not a
// descendant of it - see that file's own header comment for why a data
// context, not the runtime itself, crosses that gap.
//
// Composed only from shipped pieces: the kit's DropdownMenu primitives
// (`ui/dropdown-menu`) and Input (`ui/input`), the same inline-editable-
// title behavior thread-list.aui.tsx's own ThreadListItemRename already
// establishes (its own aui.threadListItem.rename() call, mirrored here
// since that Element is coupled to one list row's own props, not
// reusable standalone).
//
// CHAT-FIND-0923-03: the menu held Rename / Start temporary chat /
// Share / Delete - Jesse's own finding, live: this menu is this
// conversation's own actions, the same set the thread row's own
// three-dots menu shows (Rename / Archive / Delete, the shipped
// Element's fixed set - not Home's to add to or reorder), and
// temporary-chat has nothing to do with an EXISTING conversation's
// actions at all (it starts a NEW one). Temporary-chat's one real home
// is CHAT-LIST-01's own button beside New Thread, which already did
// the same job without going through this context. Share stays out
// too, not because it doesn't belong on a conversation's own actions
// in principle, but because a disabled placeholder is worse than no
// entry (SHARE-CONV-01 adds a real one once share itself exists);
// Archive isn't added either - the row's own Archive throws today by
// deliberate design (chatThreadListAdapter.ts: "the shared record has
// no archive state"), and this menu won't carry a second broken copy
// of it (CONV-ARCHIVE-01 gives both menus a real Archive together, one
// definition, once the record itself supports it). `onStartTemporary`/
// `temporaryAllowed`/`shareAllowed` are gone from `ChatHeaderData`
// itself (chatHeaderData.tsx) along with this - this menu was their
// only consumer.
//
// CHAT-HEADER-03: the title used to cap at a fixed max-w-64 (256px)
// regardless of how much room the header actually had - the template's
// own left/right header groups (commons Header.tsx) had no flex-grow/
// shrink participation of their own, so a flex row with two non-
// growing children just leaves empty space between them rather than
// letting either claim it. Mirrors the template's own flex-sizing
// convention down the whole chain instead: Header.tsx's left group
// (`flex-auto min-w-0`, `ui-v0.5.38`; `flex-nowrap` below the `sm`
// breakpoint, `ui-v0.5.39` - a review found `flex-wrap` alone forced
// a long title to wrap the whole row at 390px instead of truncating
// on its own line, both fixes documented in that file's own comments),
// this component's own root div (`flex-1`), and the title button
// itself (`flex-1`, replacing `max-w-64`) - the title now grows to
// whatever the header has left after the fixed sidebar trigger and
// the fixed right-side icons, truncating only once it must.
//
// CHAT-HEADER-02: the app icon (the exact `getIcon("message-circle")`
// SidebarContent already uses for "Chat") is the new fixed-width
// sibling the CHAT-HEADER-03 comment above named as the thing to
// re-check for the title's own shrink-0/flex-1 gap. Re-checked at
// both captured widths (1440 and 390, a 60-character title): still no
// real bug - this row's own hypothetical size is dominated by the
// icon and chevron's small fixed widths, well under either viewport's
// available space even with the icon added, so it stays in the
// "grow" branch the CHAT-HEADER-03 comment already described. The
// gap itself is unchanged (still latent, still worth a real fix if a
// much busier header slot is ever built here) - not re-litigated in
// this comment a second time, see git history for the original.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { headerRoom, stackedRoom, useParentWidth, type HeaderAction } from "@/apps/chat/chatHeaderRoom";
import { CHAT_SETTINGS_PATH } from "@/shell/pages/ChatColumn";
import { useIsPhoneLayout } from "@maipai/ui/src/dashboard/layouts/full/FullLayout";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@maipai/ui/src/ui/sheet";
import { TitleSwitcher } from "@/shell/TitleSwitcher";
import { useCodeReadiness } from "@/apps/code/useCodeReadiness";
import { useHandoffAction } from "@/apps/code/sessionActions";
import { useChatWorkspace } from "@/shell/chatWorkspacePane";
import { NewSession } from "@/apps/code/NewSession";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuPortal,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@maipai/ui/src/ui/dropdown-menu";
import { Avatar as SeededAvatar } from "@maipai/ui/src/primitives/Avatar";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { ChatUsageBody } from "@/apps/chat/ChatUsageBody";
import { ChatHeader } from "@maipai/ui/src/elements/chat-header";
import { CompanionAvatar } from "@maipai/ui/src/elements/companion-avatar";
import { getIcon } from "@maipai/ui/src/icons";

const ColumnOpenIcon = getIcon("panel-left-open");
import { useChatHeaderData } from "@/apps/chat/chatHeaderData";
import { ProgressIcon, useProgressButton } from "@/apps/progress/useProgressButton";
import { StatusIndicator } from "@maipai/ui/src/ui/status";
import { downloadChatExport } from "@/apps/chat/chatExport";
import { useCompanionAvatar, useCompanionStills } from "@/apps/chat/useCompanionAvatar";
import { ActivityGlyph } from "@maipai/ui/src/elements/activity-glyph";
import { Link } from "react-router-dom";
import { CodingSessionDialogs, type SessionAction } from "@/apps/code/codingSessionDialogs";
import { requestOpenWorkspacePane, useWorkspacePaneOpen } from "@/shell/workspacePaneSignal";
import type { PresenceRing } from "@/apps/chat/chatPresence";
import { companionImageUrl } from "@/apps/chat/companionImage";
import { useAmbientHeader, useCompanionPaneOpen } from "@/shell/ambientHeaderContext";
import { isMinor } from "@/lib/audience";

const PencilIcon = getIcon("pencil");
const TrashIcon = getIcon("trash");
const PinIcon = getIcon("pin");
const PinOffIcon = getIcon("pin-off");
const HistoryIcon = getIcon("history");
const ArchiveIcon = getIcon("archive");
const UsageGlyph = getIcon("gauge");
const MoreIcon = getIcon("more-horizontal");
const ChevronLeftIcon = getIcon("chevron-left");
const ChevronDownIcon = getIcon("chevron-down");
const BellGlyph = getIcon("bell");
// The kit header names its Call button after `name`, which is now the title (M1), so the call control is drawn here with the companion's name.
const PhoneGlyph = getIcon("phone");
const DownloadIcon = getIcon("download");

function ChatHeaderRename({ title, onRename, onDone, commitOnBlur = true }: { title: string; onRename: (title: string) => Promise<void>; onDone: () => void; commitOnBlur?: boolean }) {
  const [value, setValue] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const commit = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    const next = value.trim();
    if (!next || next === title) {
      onDone();
      return;
    }
    onRename(next).then(onDone, () => {
      settledRef.current = false;
      inputRef.current?.focus();
    });
  };

  const cancel = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onDone();
  };

  return (
    <Input
      ref={inputRef}
      aria-label={i18n._({ id: "Rename conversation", message: "Rename conversation" })}
      value={value}
      className="h-8 min-w-0 flex-1 text-base"
      onChange={(event) => setValue(event.target.value)}
      onBlur={commitOnBlur ? commit : undefined}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancel();
        }
      }}
    />
  );
}

/** RAIL-01 (owner's layout, 2026-10-06): the conversation header holds
 * only this conversation's title and actions. The title (one click
 * renames) sits on the left; the conversation's options menu and
 * `trailing` (the agent/task activity toggle's slot, when there is one)
 * sit on the right. */
/** DOTS-CHAT-01: reads the companion for the kit header. Its own component so the presence hooks (runtime and router) run only when the preview switch is on. */
function WithCompanion({ companionId, fallbackName, portrait, speaking, ring, size = "xs", children }: { size?: "xs" | "header"; companionId: string | null; fallbackName?: string; portrait?: string | null; speaking?: boolean; ring?: PresenceRing; children: (name: string, media: ReactNode) => ReactNode }) {
  // The header draws in the shell bar, outside the chat runtime: a still and the name by query only, never a player.
  const { avatar, clips } = useCompanionAvatar(companionId);
  const stills = useCompanionStills(companionId ? [companionId] : []);
  const name = avatar?.name ?? fallbackName ?? "MaiPai";
  const imageUrl = companionImageUrl(portrait, companionId ? stills[companionId] : undefined);
  // A companion with only a portrait still gets the kit avatar (a one-frame idle clip), so its state ring shows too.
  const stillClips = useMemo(() => imageUrl ? { idle: { still: imageUrl, loop: true } } : null, [imageUrl]);
  const media = avatar && clips
    ? <CompanionAvatar name={avatar.name} clips={clips} state={speaking ? "speaking" : "idle"} ring={ring ?? null} size={size} />
    : stillClips ? <CompanionAvatar name={name} clips={stillClips} state="idle" ring={ring ?? null} size={size} />
    : <SeededAvatar name={name} seed={companionId ?? "default"} {...(size === "header" ? { className: "size-10" } : {})} />;
  return children(name, media);
}

type ShellsProps = { shells?: boolean; onMenu?: (() => void) | undefined; menuExpanded?: boolean; menuControls?: string; onHistory?: (() => void) | undefined; onCall?: (() => void) | undefined };

function WorkspaceMenuItems({ data, onAttach, onDetach, onStart, onTabs }: { data: NonNullable<ReturnType<typeof useChatHeaderData>>; onAttach: () => void; onDetach: () => void; onStart: () => void; onTabs?: (() => void) | undefined }) {
  const readiness = useCodeReadiness();
  const handoff = useHandoffAction();
  return <>
    <DropdownMenuSeparator />
    {data.codingSessionId ? <><DropdownMenuItem onSelect={() => window.dispatchEvent(new Event(FIND_IN_SESSION_EVENT))}>{i18n._({ id: "Find in session", message: "Find in session" })}</DropdownMenuItem>{onTabs ? <DropdownMenuItem onSelect={onTabs}>{i18n._({ id: "Folder tabs", message: "Folder tabs" })}</DropdownMenuItem> : null}<DropdownMenuItem onSelect={() => void handoff(data.codingSessionId!)}>{i18n._({ id: "Continue on your computer", message: "Continue on your computer" })}</DropdownMenuItem><DropdownMenuItem onSelect={onAttach}>{i18n._({ id: "Change folder", message: "Change folder" })}</DropdownMenuItem><DropdownMenuItem onSelect={onDetach}>{i18n._({ id: "Remove folder", message: "Remove folder" })}</DropdownMenuItem></> : <>{data.codingSessions?.length || readiness.ready !== false ? <DropdownMenuItem disabled={!data.codingSessions?.length && readiness.ready === null} onSelect={data.codingSessions?.length ? onAttach : onStart}><FolderGlyph aria-hidden />{i18n._({ id: "Work in a folder", message: "Work in a folder" })}</DropdownMenuItem> : null}</>}
  </>;
}

/** DECISION-26: a coding chat can start a helper (a sub-session) of any kind. Phase 1 only announces the choice on the page (the sub-session cards in the thread listen);
 * routing is Phase 2. The menu is for coding chats only, so a plain chat never shows it. */
const PlusGlyph = getIcon("plus");
const FolderGlyph = getIcon("folder");
const WorkspaceGlyph = getIcon("layout-grid");
const CompactGlyph = getIcon("minimize");
const SettingsGlyph = getIcon("settings");
const HELPER_KINDS = [
  { id: "local", label: () => i18n._({ id: "Local", message: "Local" }) },
  { id: "claude-code", label: () => i18n._({ id: "Claude Code", message: "Claude Code" }) },
  { id: "codex", label: () => i18n._({ id: "Codex", message: "Codex" }) },
  { id: "claude-api", label: () => i18n._({ id: "Claude API", message: "Claude API" }) },
] as const;

export function ChatHeaderBar({ phoneRow = false, trailing, shells = false, onMenu, menuExpanded, menuControls, onHistory, onCall, chatSettings = false, leading }: { phoneRow?: boolean; trailing?: ReactNode; chatSettings?: boolean; leading?: ReactNode } & ShellsProps = {}) {
  const ambient = useAmbientHeader();
  const paneOpen = useCompanionPaneOpen();
  const { probe, width: rowWidth } = useParentWidth();
  const onPhone = useIsPhoneLayout();
  const workspacePaneOpen = useWorkspacePaneOpen();
  const data = useChatHeaderData();
  const [renaming, setRenaming] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [sessionAction, setSessionAction] = useState<SessionAction>(null);
  // Asked only while the picker is open: whether it can offer a new session beside the existing ones.
  const pickerReadiness = useCodeReadiness(workspacePickerOpen);
  const [startWorkspaceOpen, setStartWorkspaceOpen] = useState(false);
  const workspace = useChatWorkspace();

  // PREP-51: one piece of work per header: the coding session a chat works in, else the chat itself.
  const progress = useProgressButton(data?.codingSessionId ? { kind: "coding", id: data.codingSessionId } : data?.conversationExists === true && data.conversationId ? { kind: "chat", id: data.conversationId } : null, `${data?.assistantReplySignal ?? ""}:${data?.companionRing ?? ""}`);

  // Non-chat pages never call useSetChatHeaderData at all (they don't
  // import this file), so this is only ever null for one real reason:
  // /chat itself hasn't finished its own first render yet. Nothing
  // to show for that one frame - the shipped Search field is what a
  // person would otherwise briefly see instead, and swapping between
  // the two on every mount would be its own small defect.
  if (!data) return null;

  // An untitled conversation shows the same placeholder the thread list
  // uses (ThreadListItemPrimitive.Title's own `fallback="New Chat"`),
  // never a blank bar.
  const title = data.title || "New Chat";
  // On a phone the conversation's header sits in the shell's top bar (one bar, not a second row): the bar then draws as the phone row
  // does and starts with the history toggle.
  const inBar = data.inShellBar === true;
  // HEADER-BAND-01: past a phone the shell floats the bell and avatar over the top right of the page. The tablet row and the
  // companion-shells bar run edge to edge, so they leave room for it; the desktop header already reserves it (pe-28).
  // M1: the floating control is the bell, or the wider Paused capsule in its place, so the full band is kept (the capsule is about 6rem).
  // The desktop page's own header (chatSettings) leaves this to the kit too, so both sides of the centered companion stay equal.
  const reserveEnd = !onPhone && !inBar && (shells || phoneRow || chatSettings) ? true : false;
  if (inBar) phoneRow = true;
  const workspaceAllowed = data.person?.age_band !== undefined && !isMinor(data.person) && data.codingAllowed !== false && data.conversationExists === true && Boolean(data.conversationId) && Boolean(data.onWorkspaceChange);
  const selectWorkspace = async (sessionId: string | null) => {
    try {
      await data.onWorkspaceChange?.(sessionId);
      setWorkspacePickerOpen(false);
    } catch { /* The bridge reports failed saves through the app's mutation path. */ }
  };
  const workspaceItems = workspaceAllowed ? <WorkspaceMenuItems data={data} onAttach={() => setWorkspacePickerOpen(true)} onDetach={() => void selectWorkspace(null)} onStart={() => setStartWorkspaceOpen(true)} onTabs={onPhone && data.codingSessionId && workspace.tabs.length > 0 ? requestOpenWorkspacePane : undefined} /> : null;
  // A coding session ends or is deleted from here; the conversation's own Delete stays for plain chats.
  const sessionItems = (
    <>
      <DropdownMenuItem onClick={() => setSessionAction("end")}>{i18n._({ id: "End session", message: "End session" })}</DropdownMenuItem>
      <DropdownMenuItem variant="destructive" onClick={() => setSessionAction("delete")}><TrashIcon className="size-4" />{i18n._({ id: "Delete session", message: "Delete session" })}</DropdownMenuItem>
    </>
  );
  const sessionDialogs = data.codingSessionId ? <CodingSessionDialogs sessionId={data.codingSessionId} action={sessionAction} onActionClose={() => setSessionAction(null)} onGone={() => void data.onWorkspaceChange?.(null)} /> : null;
  // A phone opens the workspace pane (a full-screen sheet from the shell) by event, like the desktop Show workspace control.
  const workspacePicker = (
    <>
    <Dialog open={usageOpen} onOpenChange={setUsageOpen}><DialogContent>{usageOpen && data.conversationId ? <ChatUsageBody conversationId={data.conversationId} /> : null}</DialogContent></Dialog>
    <Dialog open={workspacePickerOpen} onOpenChange={setWorkspacePickerOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{i18n._({ id: "Choose a folder", message: "Choose a folder" })}</DialogTitle>
          <DialogDescription>{i18n._({ id: "Pick one to work in.", message: "Pick one to work in." })}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          {data.codingSessions?.map((session) => <Button key={session.id} type="button" variant="ghost" onClick={() => void selectWorkspace(session.id)}>{session.title}</Button>)}
          {!data.codingSessionId && pickerReadiness.ready === true ? <Button type="button" variant="outline" onClick={() => { setWorkspacePickerOpen(false); setStartWorkspaceOpen(true); }}>{i18n._({ id: "Start a new session", message: "Start a new session" })}</Button> : null}
        </div>
      </DialogContent>
    </Dialog>
    </>
  );

  // PRESENCE-01: the companion fronts every coding chat too, even one that was never given its own companion.
  const companionId = data.companionId ?? data.defaultCompanionId ?? null;
  // The New screen carries the companion large in the page itself, so its header stays a quiet title.
  const newScreen = data.conversationExists !== true && !data.codingSessionId;
  const selectedName = data.companions.find(({ id }) => id === companionId)?.name ?? data.companionName;
  // CHAT-16: a phone has no column beside the chat, so the list opens from a visible button (the same sheet the desktop column becomes).
  const openList = inBar ? data.onToggleSheet : onHistory;
  // S7: Compact conversation asks the open coding thread to compact itself (the thread listens for this event).
  const compactItem = data.codingSessionId ? <DropdownMenuItem onClick={() => window.dispatchEvent(new CustomEvent("maipai:compact-session", { detail: { sessionId: data.codingSessionId } }))}><CompactGlyph className="size-4" />{i18n._({ id: "Compact conversation", message: "Compact conversation" })}</DropdownMenuItem> : null;
  // The room plan: the title always wins, so what the row cannot hold moves into the "..." menu (chatHeaderRoom.ts).
  const present: HeaderAction[] = [];
  // I3: the Helper and Show workspace slots always hold their place (hidden, not removed) so the header never shifts between chats.
  const helperActive = Boolean(data.codingSessionId);
  const workspaceActive = Boolean(data.codingSessionId) && !workspacePaneOpen;
  // PREP-26: the stacked header holds only live actions: they sit at its right end, so none appearing or leaving moves anything else.
  const stacked = !onPhone && Boolean(shells || companionId);
  if (!stacked || helperActive) present.push("helper");
  if (!onPhone && (!stacked || workspaceActive)) present.push("workspace");
  if (chatSettings) present.push("settings");
  const subline = data.codingSessionId ? data.phoneSubline : undefined;
  const room = stacked ? stackedRoom(rowWidth, present, reserveEnd, subline) : headerRoom(rowWidth, present, title.length, subline);
  const helperItems = HELPER_KINDS.map((kind) => <DropdownMenuItem key={kind.id} onSelect={() => window.dispatchEvent(new CustomEvent("maipai:start-helper", { detail: { sessionId: data.codingSessionId, kind: kind.id } }))}>{kind.label()}</DropdownMenuItem>);
  const settingsButton = <Button asChild variant="ghost" size="icon" className="text-muted-foreground"><Link to={CHAT_SETTINGS_PATH} aria-label={i18n._({ id: "Chat settings", message: "Chat settings" })}><SettingsGlyph className="size-[18px]" aria-hidden="true" /></Link></Button>;
  const hasOverflow = room.overflow.some((action) => action === "settings" || (action === "helper" ? helperActive : workspaceActive));
  const overflowItems = hasOverflow ? <>
    {helperActive && room.overflow.includes("helper") ? <DropdownMenuSub><DropdownMenuSubTrigger><PlusGlyph className="size-4" />{i18n._({ id: "Start a helper", message: "Start a helper" })}</DropdownMenuSubTrigger>{onPhone ? <DropdownMenuSubContent>{helperItems}</DropdownMenuSubContent> : <DropdownMenuPortal><DropdownMenuSubContent>{helperItems}</DropdownMenuSubContent></DropdownMenuPortal>}</DropdownMenuSub> : null}
    {workspaceActive && room.overflow.includes("workspace") ? <DropdownMenuItem onClick={requestOpenWorkspacePane}><WorkspaceGlyph className="size-4" />{i18n._({ id: "Show folder", message: "Show folder" })}</DropdownMenuItem> : null}
    {room.overflow.includes("settings") ? <DropdownMenuItem asChild><Link to={CHAT_SETTINGS_PATH}><SettingsGlyph className="size-4" />{i18n._({ id: "Chat settings", message: "Chat settings" })}</Link></DropdownMenuItem> : null}
    <DropdownMenuSeparator />
  </> : null;
  const exportItems = data.conversationExists === true && data.conversationId ? <>
    <DropdownMenuItem onSelect={() => setUsageOpen(true)}><UsageGlyph className="size-4" />{i18n._({ id: "Usage", message: "Usage" })}</DropdownMenuItem>
    <DropdownMenuItem onClick={() => void downloadChatExport(data.conversationId!, "md")}><DownloadIcon className="size-4" />{i18n._({ id: "Export chat as Markdown", message: "Export chat as Markdown" })}</DropdownMenuItem>
    <DropdownMenuItem onClick={() => void downloadChatExport(data.conversationId!, "txt")}><DownloadIcon className="size-4" />{i18n._({ id: "Export chat as text", message: "Export chat as text" })}</DropdownMenuItem>
  </> : null;

  // An empty slot is a hidden, non-interactive stand-in with the same Button look, so the row does not move between chats.
  const slotPlaceholder = (slot: "helper" | "workspace", label: string) => <Button asChild variant="ghost" size="sm" className="invisible"><span data-header-slot={slot} aria-hidden="true">{slot === "helper" ? <PlusGlyph className="size-4" /> : <WorkspaceGlyph className="size-4" />}<span className="max-lg:sr-only">{label}</span></span></Button>;
  const actions = (
    <>
      {trailing}
      {progress ? <Button type="button" variant="ghost" size="icon" data-header-slot="progress" aria-label={progress.name} title={progress.name} onClick={progress.open}><ProgressIcon aria-hidden />{progress.waiting ? <StatusIndicator data-slot="progress-dot" status="degraded" ping={false} inline /> : null}</Button> : null}
      {onPhone && openList && (shells || companionId) ? <Button type="button" variant="ghost" size="icon" className="text-muted-foreground" aria-label={i18n._({ id: "Chats", message: "Chats" })} aria-haspopup="dialog" aria-expanded={data.sheetOpen === true} aria-controls="next-chat-threads" onClick={openList}><HistoryIcon className="size-[18px]" /></Button> : null}
      {data.companionRing === "working" || data.companionRing === "thinking" ? <ActivityGlyph variant="dots" label={data.companionActivityLine} /> : null}
      {room.inline.includes("workspace") ? !workspaceActive ? slotPlaceholder("workspace", i18n._({ id: "Show folder", message: "Show folder" })) : <Button type="button" variant="ghost" size="sm" data-header-slot="workspace" className="text-muted-foreground" aria-label={i18n._({ id: "Show folder", message: "Show folder" })} onClick={requestOpenWorkspacePane}><WorkspaceGlyph className="size-4" /><span className="max-lg:sr-only">{i18n._({ id: "Show folder", message: "Show folder" })}</span></Button> : null}
      {room.inline.includes("helper") ? !helperActive ? slotPlaceholder("helper", i18n._({ id: "Helper", message: "Helper" })) : <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="sm" data-header-slot="helper" className="text-muted-foreground" aria-label={i18n._({ id: "Start a helper", message: "Start a helper" })}><PlusGlyph className="size-4" /><span className="max-lg:sr-only">{i18n._({ id: "Helper", message: "Helper" })}</span></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" density="compact">
          {helperItems}
        </DropdownMenuContent>
      </DropdownMenu> : null}
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon" className="text-muted-foreground" aria-label={i18n._({ id: "Conversation actions", message: "Conversation actions" })}><MoreIcon className="size-[18px]" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" density="compact">
          {overflowItems}
          {onHistory ? <><DropdownMenuItem onClick={onHistory}><HistoryIcon className="size-4" />{i18n._({ id: "Chat history", message: "Chat history" })}</DropdownMenuItem><DropdownMenuSeparator /></> : null}
          <DropdownMenuItem onClick={() => setRenaming(true)}><PencilIcon className="size-4" />{i18n._({ id: "Rename", message: "Rename" })}</DropdownMenuItem>
          {workspaceItems}{compactItem}
          {data.pinnable ? <DropdownMenuItem onClick={() => void data.onPinChange(!data.pinned)}>{data.pinned ? <PinOffIcon className="size-4" /> : <PinIcon className="size-4" />}{data.pinned ? "Unpin" : "Pin"}</DropdownMenuItem> : null}
          <DropdownMenuItem onClick={() => void data.onArchive()}><ArchiveIcon className="size-4" />{i18n._({ id: "Archive", message: "Archive" })}</DropdownMenuItem>
          {exportItems}
          {data.codingSessionId ? sessionItems : <DropdownMenuItem variant="destructive" onClick={() => void data.onDelete()}><TrashIcon className="size-4" />{i18n._({ id: "Delete", message: "Delete" })}</DropdownMenuItem>}
          {data.ttsAvailable ? <><DropdownMenuSeparator /><DropdownMenuCheckboxItem checked={data.autoReadReplies} onCheckedChange={data.onAutoReadRepliesChange}>{i18n._({ id: "Read replies aloud", message: "Read replies aloud" })}</DropdownMenuCheckboxItem></> : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {room.inline.includes("settings") ? settingsButton : null}
      {workspacePicker}{sessionDialogs}
      <Dialog open={startWorkspaceOpen} onOpenChange={setStartWorkspaceOpen}><DialogContent size="lg"><DialogHeader><DialogTitle>{i18n._({ id: "New session", message: "New session" })}</DialogTitle></DialogHeader><NewSession conversationId={data.conversationId} onStarted={() => setStartWorkspaceOpen(false)} /></DialogContent></Dialog>
    </>
  );
  if (onPhone && (shells || companionId)) {
    // PH1: two lines. A round back control to the chat list, the title with a chevron (its menu is this conversation's actions), a muted line under it,
    // and two round icons at the end (the bell, then the overflow). Every control is named and 44px or more.
    const titlePending = !newScreen && data.titlePending === true && !data.title.trim();
    const phoneTitle = newScreen || !data.title.trim() ? i18n._({ id: "New chat", message: "New chat" }) : data.title;
    return (
      <>
        <WithCompanion companionId={companionId} fallbackName={selectedName} portrait={data.companions.find(({ id }) => id === companionId)?.portrait} speaking={data.companionSpeaking} ring={data.companionRing}>{(name, media) => <div className="@container w-full min-w-0"><header className="flex min-h-16 w-full min-w-0 flex-col justify-center px-2 py-2 @max-[20.5rem]:px-0"><div className="flex w-full min-w-0 items-center gap-1.5">
          <Button type="button" variant="outline" size="icon-lg" shape="pill" aria-label={i18n._({ id: "Chats", message: "Chats" })} aria-haspopup="dialog" aria-expanded={data.sheetOpen === true} onClick={openList}><ChevronLeftIcon className="size-5" /></Button>
          <span className="hidden shrink-0 items-center justify-center @min-[20.5rem]:flex">{media}</span>
          {titlePending ? <div className="min-w-0 flex-1 @min-[20.5rem]:min-w-[12ch]" aria-hidden /> : <div className="flex min-w-0 flex-1 flex-col @min-[20.5rem]:min-w-[12ch]">
            <Sheet open={switcherOpen} onOpenChange={setSwitcherOpen}>
              <SheetTrigger asChild>
                <Button type="button" variant="ghost" size="sm" height="auto" align="start" aria-label={phoneTitle}><span className="line-clamp-2 min-w-0 text-start leading-tight whitespace-normal">{phoneTitle}</span><ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" /></Button>
              </SheetTrigger>
              <SheetContent side="bottom" aria-describedby={undefined}>
                <SheetHeader><SheetTitle>{i18n._({ id: "Recent chats", message: "Recent chats" })}</SheetTitle></SheetHeader>
                <TitleSwitcher data={data.switcher} onPick={() => setSwitcherOpen(false)} onAll={openList} />
              </SheetContent>
            </Sheet>
            {newScreen || (data.codingSessionId && data.phoneSubline) ? null : <span className="truncate px-1 text-supporting text-muted-foreground">{name}</span>}
          </div>}
          {progress ? <Button type="button" variant="outline" size="icon-lg" shape="pill" data-header-slot="progress" aria-label={progress.name} title={progress.name} onClick={progress.open}><ProgressIcon aria-hidden />{progress.waiting ? <StatusIndicator data-slot="progress-dot" status="degraded" ping={false} inline /> : null}</Button> : null}
          <Button asChild variant="outline" size="icon-lg" shape="pill"><Link to="/activity" aria-label={i18n._({ id: "Notifications", message: "Notifications" })}><BellGlyph className="size-5" /></Link></Button>
          <DropdownMenu open={open} onOpenChange={setOpen}>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="icon-lg" shape="pill" aria-label={i18n._({ id: "Conversation actions", message: "Conversation actions" })}><MoreIcon className="size-5" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" density="compact">
                <DropdownMenuItem onClick={() => setRenaming(true)}><PencilIcon className="size-4" />{i18n._({ id: "Rename", message: "Rename" })}</DropdownMenuItem>
                {workspaceItems}{compactItem}
                <DropdownMenuItem onClick={() => void data.onArchive()}><ArchiveIcon className="size-4" />{i18n._({ id: "Archive", message: "Archive" })}</DropdownMenuItem>
                {exportItems}
                {data.codingSessionId ? sessionItems : <DropdownMenuItem variant="destructive" onClick={() => void data.onDelete()}><TrashIcon className="size-4" />{i18n._({ id: "Delete", message: "Delete" })}</DropdownMenuItem>}
              </DropdownMenuContent>
          </DropdownMenu>
        </div>
          {/* A coding session's second line takes the whole width: between the round controls it had about 100 px and cut off. */}
          {!newScreen && data.codingSessionId && data.phoneSubline ? <span className="truncate px-1 pt-1 text-center text-supporting text-muted-foreground">{`${name} · ${data.phoneSubline}`}</span> : null}
        </header></div>}</WithCompanion>
        <Dialog open={renaming} onOpenChange={setRenaming}>
          <DialogContent>
            <DialogHeader><DialogTitle>{i18n._({ id: "Rename", message: "Rename" })}</DialogTitle><DialogDescription>{title}</DialogDescription></DialogHeader>
            <ChatHeaderRename title={data.title} onRename={data.onRename} onDone={() => setRenaming(false)} commitOnBlur={false} />
          </DialogContent>
        </Dialog>
        {workspacePicker}{sessionDialogs}
      </>
    );
  }
  if (shells || companionId) {
    return (
      <>
        <span ref={probe} hidden />
        <WithCompanion size="header" companionId={companionId} fallbackName={selectedName} portrait={data.companions.find(({ id }) => id === companionId)?.portrait} speaking={data.companionSpeaking} ring={data.companionRing}>{(name, media) => <ChatHeader identityLayout="stacked" reserveEnd={reserveEnd} name={newScreen ? "" : name} media={newScreen || paneOpen ? null : media} mediaSize="md" activityLine={newScreen ? data.companionActivityLine : data.codingSessionId && data.phoneSubline ? room.subline : data.companionActivityLine} onOpenCompanionPane={newScreen ? undefined : () => window.dispatchEvent(new Event("maipai:open-companion-pane"))} identityLabel={name} end={ambient} onMenu={onMenu} start={newScreen && !leading ? undefined : <>{leading}{newScreen ? null : <Button type="button" variant="ghost" size="sm" height="auto" align="start" data-chat-header-title title={title} className="min-w-0 max-w-full shrink" onClick={() => setRenaming(true)}><span className="line-clamp-2 min-w-0 text-start leading-tight whitespace-normal">{title}</span></Button>}</>} actions={<>{actions}{onCall ? <Button type="button" variant="ghost" size="icon" aria-label={i18n._({ id: "Call {name}", message: "Call {name}", values: { name } })} onClick={onCall}><PhoneGlyph aria-hidden="true" /></Button> : null}</>} menuExpanded={menuExpanded} menuControls={menuControls} />}</WithCompanion>
        <Dialog open={renaming} onOpenChange={setRenaming}>
          <DialogContent>
            <DialogHeader><DialogTitle>{i18n._({ id: "Rename", message: "Rename" })}</DialogTitle><DialogDescription>{title}</DialogDescription></DialogHeader>
            <ChatHeaderRename title={data.title} onRename={data.onRename} onDone={() => setRenaming(false)} commitOnBlur={false} />
          </DialogContent>
        </Dialog>
        {workspacePicker}{sessionDialogs}
        <Dialog open={startWorkspaceOpen} onOpenChange={setStartWorkspaceOpen}><DialogContent size="lg"><DialogHeader><DialogTitle>{i18n._({ id: "New session", message: "New session" })}</DialogTitle></DialogHeader><NewSession conversationId={data.conversationId} onStarted={() => setStartWorkspaceOpen(false)} /></DialogContent></Dialog>
      </>
    );
  }
  return (
    <div data-chat-header-bar className={phoneRow ? `flex min-w-0 flex-1 items-center gap-1 overflow-hidden${reserveEnd ? " pe-28" : ""}` : "hidden min-w-0 flex-1 items-center gap-1 overflow-hidden lg:flex"}>
      {inBar && data.onToggleSheet ? (
        <Button variant="ghost" size="icon-lg" aria-label={data.sheetOpen ? "Hide threads" : "Show threads"} aria-expanded={data.sheetOpen === true} aria-controls="next-chat-threads" onClick={data.onToggleSheet}>
          <ColumnOpenIcon className="size-4.5" />
        </Button>
      ) : null}
      {renaming ? (
        <ChatHeaderRename title={data.title} onRename={data.onRename} onDone={() => setRenaming(false)} />
      ) : (
        <>
          {/* Keep the title button itself at the kit's 48px touch-target
              floor. A pseudo-element hit-area pad overlaps its neighbor
              here and axe does not count it as a sufficiently sized,
              separate target. */}
          <Button
            type="button"
            variant="ghost"
            align="start"
            className={phoneRow ? "h-12 min-w-12 flex-1 px-2 text-[15px] font-medium" : "-ms-2 h-9 min-w-0 max-w-full shrink px-2 text-[15px] font-medium relative before:absolute before:-inset-y-1.5 before:inset-x-0 before:content-['']"}
            onClick={() => setRenaming(true)}
          >
            <span className="min-w-0 truncate">{title}</span>
          </Button>
          {phoneRow ? null : <span className="flex-1" aria-hidden />}
          {trailing}
          {progress ? <Button type="button" variant="ghost" size="icon" data-header-slot="progress" aria-label={progress.name} title={progress.name} onClick={progress.open}><ProgressIcon aria-hidden />{progress.waiting ? <StatusIndicator data-slot="progress-dot" status="degraded" ping={false} inline /> : null}</Button> : null}
          <DropdownMenu open={open} onOpenChange={setOpen}>
            <DropdownMenuTrigger asChild>
              {/* Keep an 8px visual gap between the two independent
                  48px targets. */}
              <Button type="button" variant="ghost" size={phoneRow ? "icon-lg" : "icon"} className="text-muted-foreground" aria-label={i18n._({ id: "Conversation actions", message: "Conversation actions" })}>
                <MoreIcon className="size-[18px]" />
              </Button>
            </DropdownMenuTrigger>
            {/* The same actions, labels, icons and order as the history
                column's row menu (the kit's thread list: Rename, Pin or
                Unpin, Archive, Delete last), at its compact size. The
                row menu also has Move to project, which needs the row's
                project list and stays there. Read replies aloud is the
                header's own item, after the shared group. */}
            <DropdownMenuContent align="end" density="compact">
              <DropdownMenuItem onClick={() => setRenaming(true)}>
                <PencilIcon className="size-4" />
                {i18n._({ id: "Rename", message: "Rename" })}</DropdownMenuItem>
              {workspaceItems}{compactItem}
              {data.pinnable ? (
                <DropdownMenuItem onClick={() => void data.onPinChange(!data.pinned)}>
                  {data.pinned ? <PinOffIcon className="size-4" /> : <PinIcon className="size-4" />}
                  {data.pinned ? "Unpin" : "Pin"}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onClick={() => void data.onArchive()}>
                <ArchiveIcon className="size-4" />
                {i18n._({ id: "Archive", message: "Archive" })}</DropdownMenuItem>
              {exportItems}
              {data.codingSessionId ? sessionItems : (
              <DropdownMenuItem variant="destructive" onClick={() => void data.onDelete()}>
                <TrashIcon className="size-4" />
                {i18n._({ id: "Delete", message: "Delete" })}</DropdownMenuItem>)}
              {data.ttsAvailable ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuCheckboxItem
                    checked={data.autoReadReplies}
                    onCheckedChange={data.onAutoReadRepliesChange}
                  >
                    {i18n._({ id: "Read replies aloud", message: "Read replies aloud" })}</DropdownMenuCheckboxItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          {chatSettings ? settingsButton : null}
        </>
      )}
      {workspacePicker}{sessionDialogs}
      <Dialog open={startWorkspaceOpen} onOpenChange={setStartWorkspaceOpen}><DialogContent size="lg"><DialogHeader><DialogTitle>{i18n._({ id: "New session", message: "New session" })}</DialogTitle></DialogHeader><NewSession conversationId={data.conversationId} onStarted={() => setStartWorkspaceOpen(false)} /></DialogContent></Dialog>
    </div>
  );
}
