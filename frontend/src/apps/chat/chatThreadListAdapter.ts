import { i18n } from "@lingui/core";
import { isHubUnreachable, waitForHub } from "@/lib/hubReachability";
import { useMemo } from "react";
import { openedChat, takeCarry } from "./chatCarry";
import { useAui, type RemoteThreadListAdapter } from "@assistant-ui/react";
import { createAssistantStream } from "assistant-stream";
import { notify } from "@/lib/notify";
import { createChatHistoryAdapter } from "@/apps/chat/chatHistoryAdapter";
import { discardDraft } from "@/apps/chat/draftStore";
import { api } from "@/lib/api";
import { askDeleteMedia } from "@/apps/chat/chatDeleteMedia";
import { CHAT_DELETE_RESTORED_EVENT, isChatDeletePending, scheduleChatDelete } from "@/apps/chat/chatDeleteUndo";
import type { Conversation } from "@maipai/spec/gen/ts/conversation.js";

/** The person backed out of the delete dialog: callers treat it as "nothing happened". */
export { CHAT_DELETE_RESTORED_EVENT };

export class DeleteCancelled extends Error {}

export interface ChatThreadListOptions {
  /** getmaipai/home#206: told when a saved chat could not be opened, so the
   * page stops holding Send for a chat that will never open. */
  onOpenFailed?: (remoteId: string) => void;
  /** The household member whose own conversations to list - omit for
   * the caller's own. Restoring ConversationsPage's own admin oversight
   * (HOME-UI-02e): the server enforces who may view whom
   * (`canAccessPerson`, conversationHistory.ts); this just says who's
   * being asked for. */
  personId?: string;
  /** PROJECTS-UI-04: constrain the project page's runtime to this folder. */
  folderId?: string;
  /** A reused runtime can read the active project scope on each list reload. */
  folderIdRef?: { current: string | undefined };
  /** Rule 12 step 11: the Code filter. While `current` is "workspace" the list asks the hub for coding-workspace chats only (newest activity first, pinned first, archived left out). Read on each reload. */
  kindRef?: { current: "workspace" | undefined };
  /** CODE-09 slice 3: inside the Code filter, `needs_you` keeps the sessions that wait on the owner and `archived` lists the archived ones. Read on each reload. */
  codeSubRef?: { current: "needs_you" | "archived" | undefined };
  /** CODE-09 slice 3: the Code filter's counts from the hub's first page, or null when the hub gave none (a person who may not use Code). */
  onCodeTotals?: (totals: { needsYou: number; archived: number } | null) => void;
  /** CODE-09 slice 3: the Code filter's own list read failed (the plain-language line is the caller's). */
  onCodeListFailed?: (failed: boolean) => void;
  /** Server-side search (conversationHistory.ts's own `listConversations`
   * already matches title AND message body, not just title) - the thread
   * list's own client-side filter is skipped when this is set, so a
   * message-body-only match isn't hidden again on the way to the screen
   * (thread-list.aui.tsx's own `skipFilter`). */
  query?: string;
  /** When true, list the live session-only Incognito conversations. */
  incognito?: boolean;
  /** Called synchronously when an archive action is rejected by the hub. */
  onArchiveUnavailable?: (remoteId: string) => void;
  /** CHAT-TITLE-01: how often, and how many times, generateTitle looks for the hub's title (the hub
   * writes it in the background once the chat has been idle). */
  titlePollMs?: number;
  titlePollAttempts?: number;
  /** Supplies persisted settings when the active conversation history loads. */
  onSettingsLoaded?: (conversationId: string, settings: NonNullable<Conversation["settings"]> | undefined) => void;
}

/** THIN-INC row 5: the live temporary threads this device has seen (listed or created). The adapter is rebuilt
 * on every Incognito toggle, so the set lives at module level. It is what Incognito may open, and what
 * turning Incognito off must clear. Ids only: no title, no text. */
const incognitoThreadIds = new Set<string>();

/** Turning Incognito off: ask the hub to forget the person's temporary sessions and drop any draft stored
 * under their ids (the composer never writes one for a temporary chat; this is the belt to that brace).
 * Local forgetting happens first and the ids are kept if the hub call fails, so a retry still clears them. */
export async function discardIncognitoThreads(personId?: string): Promise<void> {
  for (const id of incognitoThreadIds) discardDraft(personId, id);
  await api.discardIncognitoConversations(personId);
  incognitoThreadIds.clear();
}

/** PROJECTS-01b: "New chat in project" asks for ONE new chat, the thread it
 * opened (its local id), to start inside that project. `initialize()` uses
 * it only for that very thread and drops it either way; the column also
 * drops it on a plain new chat, a project deleted, Incognito and a
 * profile change, so a chat never lands in a project by accident. */
let pendingFolder: { threadId: string; folderId: string } | null = null;
/** Chats `initialize()` just created inside a project, so the page can put
 * the project on the thread's own metadata (the list only learns it on its
 * next load). */
const createdInFolder = new Map<string, string>();

export function setPendingChatFolder(pending: { threadId: string; folderId: string } | null): void {
  pendingFolder = pending;
}

/** The project a pending "New chat in project" names, if any. */
export function pendingChatFolderId(): string | null {
  return pendingFolder?.folderId ?? null;
}

export function takeCreatedChatFolder(remoteId: string): string | null {
  const folderId = createdInFolder.get(remoteId) ?? null;
  createdInFolder.delete(remoteId);
  return folderId;
}

/** The last metadata the hub reported or accepted per chat, so
 * `updateCustom` sends only what changed (the kit hands it the whole
 * object for a pin and for a move alike). */
const knownCustom = new Map<string, { pinned?: boolean; folder_id?: string | null }>();
const closedConversationIds = new Set<string>();

/** Whether a previously fetched conversation needs the hub's explicit resume before its next turn. */
export function conversationNeedsResume(id: string): boolean {
  return closedConversationIds.has(id);
}

/** Resume a closed conversation once, keeping server details (including ids) out of chat UI copy. */
export async function resumeClosedConversation(id: string): Promise<void> {
  if (!closedConversationIds.has(id)) return;
  try {
    await api.resumeConversation(id);
    closedConversationIds.delete(id);
  } catch {
    throw new Error("Could not reopen this chat. Try again.");
  }
}

/** One bounded poll per conversation, shared by every caller: the runtime's own trigger after a reply and the
 * catch-up for a chat opened or returned to with no title both ask, and the hub only needs asking once. */
const titlePolls = new Map<string, Promise<string | null>>();
let titlePollRun = 0;

/** Tests only: ends every title poll still waiting. A poll outlives the page that started it (it belongs to no component), so in a
 * test process it kept reading /api/conversations/<id> through whichever fetch stub the next file had installed. */
export function __stopTitlePollsForTests(): void {
  titlePollRun += 1;
  titlePolls.clear();
}

function pollForTitle(remoteId: string, pollMs: number, attempts: number): Promise<string | null> {
  const running = titlePolls.get(remoteId);
  if (running) return running;
  const run = titlePollRun;
  const poll: Promise<string | null> = (async () => {
    let title: string | null = null;
    for (let attempt = 0; attempt < attempts && !title; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, pollMs));
      if (run !== titlePollRun) return null;
      title = (await api.conversation(remoteId).catch(() => null))?.title ?? null;
    }
    return title;
  })().finally(() => { if (titlePolls.get(remoteId) === poll) titlePolls.delete(remoteId); });
  titlePolls.set(remoteId, poll);
  return poll;
}

/** Whether an open chat should go looking for its title: it is a stored chat with at least one message, no
 * reply is still streaming, and no title has arrived. Nothing here writes a title; the hub owns that. */
export function needsTitleCatchUp(item: { remoteId?: string; title?: string; status?: string }, messageCount: number, isRunning: boolean, incognito: boolean): boolean {
  return !incognito && item.status === "regular" && Boolean(item.remoteId) && !item.title && messageCount > 0 && !isRunning;
}

/** The hub's read-side kind of the last activity (chat, picture, video, song, voice), when it sends one. */
function lastKindOf(row: object): string | null { const kind = (row as { last_kind?: unknown }).last_kind; return typeof kind === "string" && kind ? kind : null; }

function rememberCustom(remoteId: string, custom: { pinned?: boolean; folder_id?: string | null; coding_session_id?: string | null; coding_session_state?: string | null; coding_session_unread?: boolean; /** The sidebar rows: the last line said and the companion who answers. */ preview?: string | null; companion_id?: string | null; last_kind?: string | null }) {
  knownCustom.set(remoteId, custom);
  return { ...custom };
}

/** CHAT-18: the list loads in cursor pages of THREAD_LIST_PAGE chats, and the next page when the person reaches the bottom. */
export const THREAD_LIST_PAGE = 30;

/** What the page needs to ask for the next page of the list and to know whether there is one. */
export interface ThreadListPager {
  /** True while the hub holds chats beyond the pages read so far. */
  hasMore(): boolean;
  /** Reads one more page. `reload` re-runs the adapter's list() (the runtime's own `threads.reload()`); a second call while one runs does nothing. */
  loadMore(reload: () => Promise<unknown>): Promise<void>;
  /** Reads every remaining page: a project's chats and a search look through the whole list, not the pages shown. */
  loadAll(reload: () => Promise<unknown>): Promise<void>;
}

const pagers = new WeakMap<RemoteThreadListAdapter, ThreadListPager>();

/** The pager of an adapter made by `createChatThreadListAdapter`, or undefined for an Incognito list (which is never paged). */
export function threadListPagerOf(adapter: RemoteThreadListAdapter): ThreadListPager | undefined {
  return pagers.get(adapter);
}

export function createChatThreadListAdapter(selfName: string, options: ChatThreadListOptions = {}): RemoteThreadListAdapter {
  const { personId, query, folderId, folderIdRef, kindRef, codeSubRef, onCodeTotals, onCodeListFailed, incognito = false, onArchiveUnavailable, onSettingsLoaded, onOpenFailed, titlePollMs = 3000, titlePollAttempts = 40 } = options;
  // Pages read beyond the first, kept so a reload (a new chat, a rename) shows the same depth the person scrolled to.
  const paging = { extraPages: 0, all: false, hasMore: false, busy: false };
  async function pagedRows() {
    const wantAll = paging.all || Boolean(query) || Boolean(folderIdRef?.current ?? folderId);
    const seen = new Set<string>();
    const rows: Awaited<ReturnType<typeof api.conversationListPage>>["items"] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
      const workspaceOnly = kindRef?.current === "workspace";
      const sub = workspaceOnly ? codeSubRef?.current : undefined;
      const result = await api.conversationListPage({ person: personId, query, ...(workspaceOnly ? { kind: "workspace" as const, view: "code" as const, ...(sub === "archived" ? { archived: "only" as const } : {}), ...(sub === "needs_you" ? { needsYou: true } : {}) } : { archived: "include" as const }), cursor, limit: THREAD_LIST_PAGE });
      if (workspaceOnly && page === 0) onCodeTotals?.(typeof result.needs_you_total === "number" && typeof result.archived_total === "number" ? { needsYou: result.needs_you_total, archived: result.archived_total } : null);
      // A chat that moved to the top while paging can show on two pages; the first (newest) read stands.
      for (const row of result.items ?? []) if (!seen.has(row.id)) { seen.add(row.id); rows.push(row); }
      cursor = result.next_cursor ?? null;
      if (!cursor || !(wantAll || page < paging.extraPages)) break;
    }
    paging.hasMore = cursor !== null;
    return rows;
  }
  let pagerOfThisAdapter: ThreadListPager | undefined;
  if (!incognito) {
    const pager: ThreadListPager = {
      hasMore: () => paging.hasMore,
      async loadMore(reload) {
        if (paging.busy || !paging.hasMore) return;
        paging.busy = true;
        paging.extraPages += 1;
        try { await reload(); } finally { paging.busy = false; }
      },
      async loadAll(reload) {
        if (paging.busy || !paging.hasMore) return;
        paging.busy = true;
        paging.all = true;
        try { await reload(); } finally { paging.busy = false; }
      },
    };
    pagerOfThisAdapter = pager;
  }
  const adapter: RemoteThreadListAdapter = {
    async list() {
      let rows: Awaited<ReturnType<typeof pagedRows>> = [];
      if (incognito) rows = await api.incognitoConversationList(personId);
      else if (kindRef?.current === "workspace") {
        // The Code filter keeps its chips when its read fails: the list says so in plain words and the person can go back.
        try { rows = await pagedRows(); onCodeListFailed?.(false); } catch { onCodeListFailed?.(true); }
      } else rows = await pagedRows();
      if (incognito) for (const row of rows) incognitoThreadIds.add(row.id);
      const activeFolderId = folderIdRef?.current ?? folderId;
      return { threads: rows.filter((row) => row.surface === "chat" && !isChatDeletePending(row.id) && (!activeFolderId || (row.folder_id === activeFolderId && !row.archived))).map((row) => ({
        status: row.archived ? ("archived" as const) : ("regular" as const),
        remoteId: row.id,
        // HOME-01: the adult's helper thread has one plain name, in the person's language, whatever its stored title.
        title: row.helper ? i18n._({ id: "From your helper", message: "From your helper" }) : row.title ?? undefined,
        lastMessageAt: new Date(row.last_turn_at ?? row.created_at),
        custom: rememberCustom(row.id, { pinned: row.pinned, folder_id: row.folder_id ?? null, coding_session_id: row.coding_session_id ?? null, coding_session_state: row.coding_session_state ?? null, ...(row.coding_session_unread === true ? { coding_session_unread: true } : {}), ...(row.preview ? { preview: row.preview } : {}), ...(row.companion_id ? { companion_id: row.companion_id } : {}), ...(lastKindOf(row) ? { last_kind: lastKindOf(row)! } : {}) }),
      })) };
    },
    async rename(remoteId, title) { await api.renameConversation(remoteId, title); },
    // `RemoteThreadListAdapter`'s own sanctioned per-thread metadata
    // extension point (types.d.ts: `custom`/`updateCustom`, not
    // something this file invented) - the kit's own thread-list.aui.tsx
    // reads `custom.pinned` and calls this to toggle it. No `title` in
    // the PATCH body (api.ts's own `setConversationPinned`), so pinning
    // never has to know or resend the conversation's current title.
    // PROJECTS-01b: `folder_id` travels the same way (the kit's projects
    // mode sets it to move a chat); only a changed field is sent.
    async updateCustom(remoteId, custom) {
      if (!custom) return;
      const known = knownCustom.get(remoteId) ?? {};
      if (typeof custom.pinned === "boolean" && custom.pinned !== known.pinned) {
        await api.setConversationPinned(remoteId, custom.pinned);
      }
      const folderId = custom.folder_id === null || typeof custom.folder_id === "string" ? custom.folder_id : undefined;
      if (folderId !== undefined && folderId !== (known.folder_id ?? null)) {
        await api.setConversationFolder(remoteId, folderId);
      }
      rememberCustom(remoteId, { pinned: typeof custom.pinned === "boolean" ? custom.pinned : known.pinned, folder_id: folderId !== undefined ? folderId : (known.folder_id ?? null) });
    },
    // CONV-ARCHIVE-01: archive state lives on the hub (PATCH {archived}). A failure rejects so the
    // runtime rolls back its optimistic status; the toast says why nothing moved.
    async archive(remoteId) {
      try {
        await api.setConversationArchived(remoteId, true);
      } catch (error) {
        notify.problem(i18n._({ id: "Could not archive this chat. Try again.", message: "Could not archive this chat. Try again." }));
        onArchiveUnavailable?.(remoteId);
        throw error;
      }
    },
    async unarchive(remoteId) {
      try {
        await api.setConversationArchived(remoteId, false);
      } catch (error) {
        notify.problem(i18n._({ id: "Could not restore this chat. Try again.", message: "Could not restore this chat. Try again." }));
        throw error;
      }
    },
    async delete(remoteId) {
      // A chat that made pictures or videos asks whether they go too; a failed count never blocks the delete.
      const count = await api.conversationMediaCount(remoteId).catch(() => ({ images: 0, videos: 0 }));
      const choice = count.images + count.videos > 0 ? await askDeleteMedia(count) : "keep";
      if (choice === "cancel") throw new DeleteCancelled();
      // CHAT-06: the chat leaves the list now; the hub delete goes out after the Undo window (or on page leave).
      scheduleChatDelete(remoteId, choice === "delete", {
        send: (id, media, keepalive) => api.deleteConversation(id, { media, keepalive }),
        notify: (notice) => {
          if (notice.failed) notify.warning(i18n._({ id: "Could not delete this chat. It is back in your list.", message: "Could not delete this chat. It is back in your list." }));
          else notify.info(i18n._({ id: "Chat deleted", message: "Chat deleted" }), { duration: notice.durationMs, action: { label: i18n._({ id: "Undo", message: "Undo" }), onClick: notice.undo } });
        },
      });
    },
    async initialize(threadId) {
      // Issue #163 / the persistence-boundary design (docs/plans/
      // privacy-mode-2026-09-24.md, 2026-09-26): this used to mint a
      // durable row unconditionally, before a single message existed -
      // by the time the first turn went out with `temporary: true`,
      // resolveOrCreateConversation() was handed a real id and never
      // read the flag. `incognito` is this adapter's own option
      // (already threaded into `list()`, ChatPage.tsx's own
      // `{ incognito: temporaryNext }`); reading it here is the fix -
      // the in-memory session the backend's own createConversation()
      // already builds for `mode: "temporary"`, now actually asked for.
      // THIN-3G: a new chat started after a carry offer brings that chat's
      // summary along. A carry the hub refuses (a temporary chat's summary
      // into a saved chat) starts a plain new chat instead.
      const carryFrom = takeCarry();
      // PROJECTS-01b: Incognito never starts a chat in a project.
      const folderId = !incognito && pendingFolder?.threadId === threadId ? pendingFolder.folderId : undefined;
      pendingFolder = null;
      const mode = incognito ? "temporary" : undefined;
      // A chat always starts: a carry or a project the hub refuses (gone,
      // not this person's) falls back to a plain new chat.
      const plain = () => api.createConversation(mode);
      const start = () => carryFrom || folderId
        ? api.createConversation(mode, carryFrom ?? undefined, folderId).catch(() => (carryFrom && folderId ? api.createConversation(mode, undefined, folderId).catch(plain) : plain()))
        : plain();
      // CHAT-PAUSE-01: a hub that is restarting or updating does not answer.
      // The first message waits for it (asking every few seconds, up to five
      // minutes) and the chat then starts once, so nothing typed is lost.
      const row = await start().catch(async (error: unknown) => {
        if (!isHubUnreachable(error) || !(await waitForHub(AbortSignal.timeout(300_000)))) throw error;
        return start();
      });
      if (row.folder_id) {
        createdInFolder.set(row.id, row.folder_id);
        rememberCustom(row.id, { pinned: false, folder_id: row.folder_id });
      }
      // A stored row for a temporary request is a leak: refuse it, never adopt it as the Incognito thread.
      if (incognito && row.mode !== "temporary") throw new Error("Incognito could not start a private chat.");
      if (incognito) incognitoThreadIds.add(row.id);
      return { remoteId: row.id };
    },
    async fetch(remoteId) {
      openedChat(remoteId);
      try {
        // Incognito opens only its own live threads, never a stored chat.
        if (incognito && !incognitoThreadIds.has(remoteId)) throw new Error("This chat is not part of Incognito.");
        const row = await api.conversation(remoteId);
        if (row.surface !== "chat") throw new Error("This conversation is not a chat.");
        if (row.status === "closed") closedConversationIds.add(remoteId);
        else closedConversationIds.delete(remoteId);
        // The same metadata list() gives: without it an opened chat drops out of its project and its pin in the column.
        return { status: "regular", remoteId: row.id, title: row.title ?? undefined, custom: rememberCustom(row.id, { pinned: row.pinned, folder_id: row.folder_id ?? null, coding_session_id: row.coding_session_id ?? null }) };
      } catch (error) {
        onOpenFailed?.(remoteId);
        throw error;
      }
    },
    // CHAT-TITLE-01: the hub writes a model topic title in the background once the chat has been
    // idle (backend conversationTitle.ts); this only waits for it and hands it to the list. Nothing is
    // written back and the first message is never used as a stand-in, so a chat the hub did not title
    // (Incognito, a refused title) stays "New chat" until the next list load.
    async generateTitle(remoteId) {
      const title = incognito ? null : await pollForTitle(remoteId, titlePollMs, titlePollAttempts);
      return createAssistantStream((controller) => { if (title) controller.appendText(title); });
    },
    unstable_useAdapters: function useChatAdapters() {
      const aui = useAui();
      return useMemo(() => ({ history: createChatHistoryAdapter(selfName, () => aui.threadListItem().getState().remoteId, onSettingsLoaded) }), [aui]);
    },
  };
  if (pagerOfThisAdapter) pagers.set(adapter, pagerOfThisAdapter);
  return adapter;
}
