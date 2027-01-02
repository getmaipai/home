import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

const key = (personId: string) => ["settings", "person", personId, "ui.rail_expanded"] as const;
const setting = "ui.rail_expanded";

/** UI-SPEED-05: the state this browser last saw for this person. The sidebar used to start collapsed and open when the setting arrived,
 * which moved the whole page sideways on every load. The setting still wins as soon as it is read. */
export const RAIL_MEMORY_KEY = (personId: string) => `maipai:rail-expanded:${personId}`;
function remembered(personId: string): boolean {
  try { return typeof localStorage !== "undefined" && localStorage.getItem(RAIL_MEMORY_KEY(personId)) === "1"; } catch { return false; }
}
function remember(personId: string, expanded: boolean): void {
  try { localStorage.setItem(RAIL_MEMORY_KEY(personId), expanded ? "1" : "0"); } catch { /* storage blocked */ }
}

export function useRailExpanded(personId: string): [boolean, (expanded: boolean) => void] {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["settings-values", `person:${personId}`], queryFn: () => api.settingsValues(`person:${personId}`) });
  const row = query.data?.find((item) => item.key === setting);
  const [expanded, setExpanded] = useState(() => remembered(personId));
  const read = query.isSuccess;
  useEffect(() => {
    // Until the setting is read, what this browser remembers stands.
    if (!read) { setExpanded(remembered(personId)); return; }
    const next = row?.source === "user" && row.value === true;
    setExpanded(next);
    remember(personId, next);
  }, [personId, read, row?.source, row?.value]);
  const mutation = useMutation({
    mutationFn: (next: boolean) => api.setSetting(`person:${personId}`, setting, next),
    onMutate: async (next) => {
      await client.cancelQueries({ queryKey: key(personId) });
      const previous = client.getQueryData<Awaited<ReturnType<typeof api.settingsValues>>>(["settings-values", `person:${personId}`]);
      client.setQueryData(["settings-values", `person:${personId}`], (old: typeof previous) => [...(old ?? []).filter((item) => item.key !== setting), { key: setting, value: next, source: "user" }]);
      return { previous };
    },
    onError: (_error, _next, context) => client.setQueryData(["settings-values", `person:${personId}`], context?.previous),
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: key(personId) });
    },
  });
  return [expanded, (next) => { setExpanded(next); remember(personId, next); mutation.mutate(next); }];
}
