import { useMemo } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useSharedReads } from "@/lib/sharedReads";
import { defaultPinnedRoutes, effectivePinnedRoutes } from "@/shell/appCatalog";
import { useAppRows } from "@/shell/useAppCatalog";

// `ui.pinned_apps` (person scope, backend/src/settings/uiKeys.ts): a JSON
// array of `NavEntry.to` values, in pin order. Read/write through
// TanStack Query rather than `useAppearance.ts`'s plain useState (step 2,
// written before the query layer existed in step 3): this setting has
// two independent write sites (Home's strip, and each app's own header
// pin toggle in Shell.tsx), and the query cache is what keeps them in
// sync without either one knowing the other exists.
const queryKey = (personId: string) => ["settings", "person", personId, "ui.pinned_apps"] as const;

// LEFTNAV-APPS-01: a person who has never pinned or unpinned anything (the setting still has its default) starts with the
// apps whose manifests say `pinned_by_default`; the first pin or unpin saves the whole list, and from then on theirs
// wins, even when it is empty. The query holds `null` for "never chosen".
function parsePinned(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function usePinnedApps(personId: string): {
  pinned: string[];
  isPinned: (navTo: string) => boolean;
  togglePin: (navTo: string) => void;
  movePin: (navTo: string, offset: -1 | 1) => void;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
} {
  const queryClient = useQueryClient();
  const reads = useSharedReads();

  const query = useQuery({
    queryKey: queryKey(personId),
    queryFn: async () => {
      const values = await reads.settingsValues(`person:${personId}`);
      const row = values.find((v) => v.key === "ui.pinned_apps");
      return row?.source === "user" ? parsePinned(row.value) : null;
    },
  });

  const mutationKey = queryKey(personId);
  const savingCount = useIsMutating({ mutationKey });
  const mutation = useMutation({
    mutationKey,
    mutationFn: (next: string[]) => api.setSetting(`person:${personId}`, "ui.pinned_apps", JSON.stringify(next)),
    // Optimistic: a pin toggle is a light, frequent, low-stakes action
    // (unlike a destructive batch action, which waits for the real
    // result) - the cache is set immediately so both the header button
    // and Home's strip update in the same frame the household member
    // clicks, and corrected if the write itself fails.
    onMutate: async (next) => {
      await queryClient.cancelQueries({ queryKey: queryKey(personId) });
      const previous = queryClient.getQueryData<string[] | null>(queryKey(personId));
      queryClient.setQueryData(queryKey(personId), next);
      return { previous };
    },
    onError: (_err, _next, context) => {
      if (context) queryClient.setQueryData(queryKey(personId), context.previous ?? null);
    },
    // The write changed the person's settings: the shared read (`lib/sharedReads.ts`) is stale too, so the refetch below asks the hub.
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ["settings-values", `person:${personId}`] });
      await queryClient.invalidateQueries({ queryKey: queryKey(personId) });
    },
  });

  const rows = useAppRows();
  const pinned = useMemo(() => query.data === null || query.data === undefined
    ? defaultPinnedRoutes(rows)
    : [...effectivePinnedRoutes(query.data, defaultPinnedRoutes(rows))], [query.data, rows]);

  function isPinned(navTo: string): boolean {
    return pinned.includes(navTo);
  }

  function togglePin(navTo: string): void {
    if (query.isLoading || savingCount > 0) return;
    mutation.mutate(isPinned(navTo) ? pinned.filter((id) => id !== navTo) : [...pinned, navTo]);
  }

  function movePin(navTo: string, offset: -1 | 1): void {
    if (query.isLoading || savingCount > 0) return;
    const from = pinned.indexOf(navTo);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= pinned.length) return;
    const next = [...pinned];
    [next[from], next[to]] = [next[to]!, next[from]!];
    mutation.mutate(next);
  }

  return { pinned, isPinned, togglePin, movePin, isLoading: query.isLoading, isSaving: savingCount > 0, error: query.isError ? "Could not load your favorites. Refresh to try again." : mutation.isError ? "Could not save your favorites. Please try again." : null };
}
