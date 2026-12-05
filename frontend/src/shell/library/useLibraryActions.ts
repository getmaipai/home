// Every change the Library page makes to a file, in one place. Each call goes to a hub route that checks the caller
// again (owner only, age band, role), so the page never relies on hiding a button.
import { useQueryClient } from "@tanstack/react-query";
import { api, type LibraryItem } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { useToast } from "@maipai/ui/src/primitives/Toast";

export interface BatchResult { done: string[]; refused: { id: string; reason: string }[] }
const NOT_YOURS = "it is not yours to change";

export function useLibraryActions(meId: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const refresh = async () => {
    await Promise.all(["library", "library-summary", "library-trash", "storage-usage", "file-shares"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));
  };
  const reason = (error: unknown) => errorLine(error, "Home could not do that. Check your connection and try again.");

  async function each(items: readonly LibraryItem[], run: (item: LibraryItem) => Promise<unknown>, ownOnly = true): Promise<BatchResult> {
    const result: BatchResult = { done: [], refused: [] };
    for (const item of items) {
      if (ownOnly && item.owner.id !== meId) { result.refused.push({ id: item.id, reason: NOT_YOURS }); continue; }
      try { await run(item); result.done.push(item.id); }
      catch (error) { result.refused.push({ id: item.id, reason: reason(error) }); }
    }
    await refresh();
    return result;
  }

  return {
    refresh,
    trash: async (items: readonly LibraryItem[]) => {
      const result = await each(items, (item) => api.trashLibraryFile(item.id));
      if (result.done.length > 0) toast.push("Moved to Trash", { kind: "recovery", duration: 8000, action: { label: "Undo", onSelect: () => { void (async () => {
        const restored = await Promise.allSettled(result.done.map((id) => api.restoreLibraryFile(id)));
        await refresh();
        const failed = restored.filter((entry) => entry.status === "rejected").length;
        if (failed > 0) toast.push(`${failed} file${failed === 1 ? "" : "s"} could not be restored. Open Trash and try again.`);
      })(); } } });
      return result;
    },
    keep: (items: readonly LibraryItem[]) => each(items, (item) => item.retention === "kept" ? Promise.resolve() : api.updateLibraryFile(item.id, { keep: true })),
    favorite: (items: readonly LibraryItem[], favorite = true) => each(items.filter((item) => item.kind === "image" || item.kind === "video"), (item) => api.appAction(item.kind, "favorite", { id: item.id, favorite })),
    moveToCollection: (items: readonly LibraryItem[], collectionId: string) => each(items.filter((item) => item.kind === "image"), (item) => api.appAction("image", "add-to-collection", { collection_id: collectionId, file_id: item.id })),
    restore: async (ids: readonly string[]) => {
      const result: BatchResult = { done: [], refused: [] };
      for (const id of ids) {
        try { await api.restoreLibraryFile(id); result.done.push(id); } catch (error) { result.refused.push({ id, reason: reason(error) }); }
      }
      await refresh();
      return result;
    },
    purge: async (ids: readonly string[]) => {
      const result: BatchResult = { done: [], refused: [] };
      for (const id of ids) {
        try { await api.purgeLibraryFile(id); result.done.push(id); } catch (error) { result.refused.push({ id, reason: reason(error) }); }
      }
      await refresh();
      return result;
    },
    rename: async (id: string, name: string) => { await api.updateLibraryFile(id, { name: name.trim() === "" ? null : name.trim() }); await refresh(); },
    recheck: async (id: string) => { await api.recheckLibraryAudience(id); await refresh(); },
    reason,
  };
}

/** "4 files moved to Trash. 1 could not be moved to Trash: it is not yours to change." `failed` gets the refused count and the first reason. */
export function batchSentence(result: BatchResult, done: (count: number) => string, failed: (count: number, reason: string) => string): string {
  const parts: string[] = [];
  if (result.done.length > 0) parts.push(`${done(result.done.length)}.`);
  if (result.refused.length > 0) {
    const first = result.refused[0]!.reason;
    parts.push(failed(result.refused.length, `${first.charAt(0).toLowerCase()}${first.slice(1).replace(/\.$/, "")}`));
  }
  return parts.join(" ");
}
