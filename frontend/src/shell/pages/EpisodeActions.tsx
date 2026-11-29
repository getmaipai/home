// EPISODE-BAR-02: the data and actions behind the 3-dot menu at the end of an episode's title row. The menu itself (a kit DropdownMenu) is drawn in
// shell/mediaHost.tsx's `detailsTitleAction`, so no Home component wraps the Element (RULES.md rule 9).
import type { ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, request } from "@/lib/api";

export type EpisodeRow = { id: string; queued?: boolean; saved?: boolean };

const post = (path: string, body: Record<string, unknown>) => request<unknown>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Reads one episode's queue/save state and hands the menu its row and a `run`. Renders only what `children` returns (the kit menu, drawn by the caller). */
export function EpisodeActions({ id, children }: { id: string; children: (row: EpisodeRow, run: (path: string, body: Record<string, unknown>) => Promise<void>) => ReactNode }) {
  const queryClient = useQueryClient();
  const key = ["podcasts", "episode-bar", id];
  const item = useQuery({ queryKey: key, enabled: id !== "", staleTime: 15_000, queryFn: async () => { const rows = await api.appData<EpisodeRow | EpisodeRow[]>("podcasts", "item", { scope: "item", id }); return Array.isArray(rows) ? rows[0] : rows; } });
  if (!id || !item.data) return null;
  const run = async (path: string, body: Record<string, unknown>) => { try { await post(path, body); } finally { await queryClient.invalidateQueries({ queryKey: key }); } };
  return <>{children(item.data, run)}</>;
}
