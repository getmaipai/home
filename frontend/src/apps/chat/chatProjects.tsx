import { i18n } from "@lingui/core";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AssistantRuntime } from "@assistant-ui/react";
import { notify } from "@/lib/notify";
import type { ThreadListProjects } from "@maipai/ui/src/elements/thread-list.aui";
import { ProjectSettingsDialog, type ProjectSettingsValue } from "@maipai/ui/src/elements/project-settings";
import { useNavigate } from "react-router-dom";
import { api, type ChatFolderView, type Roster } from "@/lib/api";
import { pendingChatFolderId, setPendingChatFolder, takeCreatedChatFolder } from "@/apps/chat/chatThreadListAdapter";
import { isChild } from "@/lib/audience";

// PROJECTS-01b (CHAT-PROJECT-01): the person's projects for the kit thread
// list's projects mode. Data and copy only; the kit draws every row
// (rule 9). Who may do what is the hub's rule (lib/chatFolders.ts): an
// adult or teen manages their own, a child moves chats in and out of the
// projects a parent made, and Incognito offers no project at all.

export const chatFoldersQueryKey = (personId: string) => ["chat-folders", personId] as const;

/** The projects mode for the signed-in person's column, or undefined in
 * Incognito. `onNewChatStarted` closes the phone sheet, the same as New chat. */
export function useChatProjects({ person, temporary, onNewChatStarted, runtime }: { person: Roster; temporary: boolean; onNewChatStarted: () => void; runtime: AssistantRuntime }): { projects: ThreadListProjects | undefined; settingsDialog: ReactNode } {
  const threads = runtime.threads;
  const subscribeThreads = useCallback((notify: () => void) => threads.subscribe(notify), [threads]);
  const getThreadsSnapshot = useCallback(() => threads.getState(), [threads]);
  const threadList = useSyncExternalStore(subscribeThreads, getThreadsSnapshot, getThreadsSnapshot);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const foldersQuery = useQuery({ queryKey: chatFoldersQueryKey(person.id), queryFn: () => api.chatFolders(undefined, { scope: "all" }), enabled: !temporary });
  const refresh = () => queryClient.invalidateQueries({ queryKey: chatFoldersQueryKey(person.id) });
  const [editingId, setEditingId] = useState<string | null>(null);
  // "+" opens the same settings dialog as Edit project, on a blank record;
  // nothing exists until Save, so Cancel creates nothing.
  const [creating, setCreating] = useState(false);

  // A chat "New chat in project" just created: put its project on the
  // thread's own metadata so it lists under the project at once (the hub
  // already stored it; the adapter knows, so nothing is sent again).
  const mainRemoteId = threadList.threadItems[threadList.mainThreadId]?.remoteId;
  useEffect(() => {
    if (!mainRemoteId) return;
    const folderId = takeCreatedChatFolder(mainRemoteId);
    if (!folderId) return;
    const item = threads.mainItem;
    void item.updateCustom({ ...item.getState().custom, folder_id: folderId });
  }, [mainRemoteId, threads]);

  // A pending "New chat in project" applies only to the new chat it opened:
  // opening any other chat, Incognito, and another person drop it.
  const onNewThread = threadList.mainThreadId === threadList.newThreadId;
  useEffect(() => {
    if (!onNewThread) setPendingChatFolder(null);
  }, [onNewThread]);
  // Only on a real change, so a rerender or search-state change never drops
  // a pending project selection.
  const scope = `${person.id}:${temporary}`;
  const scopeRef = useRef(scope);
  useEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    setPendingChatFolder(null);
    setEditingId(null);
    setCreating(false);
  }, [scope]);

  const folders: ChatFolderView[] = Array.isArray(foldersQuery.data) ? foldersQuery.data : [];
  const editing = temporary ? null : folders.find((folder) => folder.id === editingId) ?? null;
  const projects = useMemo<ThreadListProjects | undefined>(() => {
    if (temporary) return undefined;
    const canManage = !isChild(person);
    const allManage = folders.length > 0 && folders.every((folder) => folder.access === "manage");
    const allEditable = folders.length > 0 && folders.every((folder) => folder.access === "manage" || folder.access === "edit");
    return {
      folders: folders.map((folder) => ({ id: folder.id, name: folder.name, icon: folder.icon, color: folder.color, pinned: folder.pinned })),
      canManage,
      canMove: true,
      defaultOpen: false,
      onSeeAll: () => navigate("/chat/projects"),
      onNew: canManage ? () => setCreating(true) : undefined,
      onDelete: canManage && allManage
        ? async (id) => {
            try {
              if (pendingChatFolderId() === id) setPendingChatFolder(null);
              await api.deleteChatFolder(id);
              await refresh();
              // Its chats are kept, out of any project: reload the list so
              // each chat's own metadata says so.
              await threads.reload();
            } catch {
              notify.problem(i18n._({ id: "Could not delete that project. Try again.", message: "Could not delete that project. Try again." }));
            }
          }
        : undefined,
      onEdit: allEditable ? (id) => setEditingId(id) : undefined,
      onPin: allManage
        ? async (id, pinned) => {
            try {
              await api.updateChatFolder(id, { pinned });
              await refresh();
            } catch {
              notify.problem(i18n._({ id: "Could not update that project. Try again.", message: "Could not update that project. Try again." }));
            }
          }
        : undefined,
      onNewChat: async (id) => {
        // Awaited: the pending project is keyed to the new thread the switch
        // opens, read only once the switch has finished.
        await Promise.resolve(threads.switchToNewThread());
        setPendingChatFolder({ threadId: threads.getState().mainThreadId, folderId: id });
        onNewChatStarted();
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh only closes over stable values
  }, [temporary, person.role, folders, runtime, threads, onNewChatStarted, navigate]);

  const value: ProjectSettingsValue | null = editing ? {
    name: editing.name,
    icon: editing.icon,
    color: editing.color,
    description: editing.description,
    instructions: editing.instructions,
    memory_mode: editing.memory_mode,
  } : null;
  const canEdit = editing?.access === "manage" || editing?.access === "edit";
  const newDialog = creating && !temporary && person.role !== "child" ? (
    <ProjectSettingsDialog
      open
      onOpenChange={(open) => { if (!open) setCreating(false); }}
      value={{ name: "", icon: "", color: "", description: "", instructions: "", memory_mode: "project_only" }}
      memoryModes={[]}
      onSave={async (patch) => {
        try {
          const { name = "", ...rest } = patch;
          const made = await api.createChatFolder(name);
          if (Object.keys(rest).length > 0) await api.updateChatFolder(made.id, rest);
          await refresh();
        } catch (error) {
          notify.problem(i18n._({ id: "Could not make that project. Try again.", message: "Could not make that project. Try again." }));
          throw error;
        }
      }}
      labels={{
        title: i18n._({ id: "New project", message: "New project" }),
        summary: i18n._({ id: "Name the project and set its icon and instructions.", message: "Name the project and set its icon and instructions." }),
        instructionsHelp: "These instructions shape answers in this project.",
      }}
    />
  ) : null;
  const settingsDialog = newDialog ?? (editing && value ? (
    <ProjectSettingsDialog
      open
      onOpenChange={(open) => { if (!open) setEditingId(null); }}
      value={value}
      memoryModes={[]}
      readOnly={!canEdit}
      onSave={async (patch) => {
        try {
          await api.updateChatFolder(editing.id, patch);
          await refresh();
        } catch (error) {
          notify.problem(i18n._({ id: "Could not save that project. Try again.", message: "Could not save that project. Try again." }));
          throw error;
        }
      }}
      onDelete={editing.access === "manage" ? async () => {
        try {
          if (pendingChatFolderId() === editing.id) setPendingChatFolder(null);
          await api.deleteChatFolder(editing.id);
          await refresh();
          await threads.reload();
        } catch (error) {
          notify.problem(i18n._({ id: "Could not delete that project. Try again.", message: "Could not delete that project. Try again." }));
          throw error;
        }
      } : undefined}
      labels={{
        instructionsHelp: "These instructions shape answers in this project.",
        confirmDelete: "Its chats stay.",
      }}
    />
  ) : null);
  return { projects, settingsDialog };
}
