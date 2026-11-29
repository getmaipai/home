// EPISODE-BAR-02: the 3-dot menu at the end of an episode's title row (Add to queue, Save on the hub, Download, Bookmark). The kit's player details draw it through the media host.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { getIcon } from "@maipai/ui/src/icons";
import { api, request } from "@/lib/api";

const MoreIcon = getIcon("more-horizontal");

type Item = { id: string; queued?: boolean; saved?: boolean };

const post = (path: string, body: Record<string, unknown>) => request<unknown>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export function EpisodeMenu({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const key = ["podcasts", "episode-bar", id];
  const item = useQuery({ queryKey: key, enabled: id !== "", staleTime: 15_000, queryFn: async () => { const rows = await api.appData<Item | Item[]>("podcasts", "item", { scope: "item", id }); return Array.isArray(rows) ? rows[0] : rows; } });
  if (!id || !item.data) return null;
  const row = item.data;
  const run = async (path: string, body: Record<string, unknown>) => { try { await post(path, body); } finally { await queryClient.invalidateQueries({ queryKey: key }); } };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={i18n._({ id: "More actions for this episode", message: "More actions for this episode" })}><MoreIcon aria-hidden="true" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void run("/api/plugins/podcasts/queue", { media_id: id, on: !row.queued })}>{row.queued ? i18n._({ id: "Remove from queue", message: "Remove from queue" }) : i18n._({ id: "Add to queue", message: "Add to queue" })}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run("/api/plugins/podcasts/save", { media_id: id, on: !row.saved })}>{row.saved ? i18n._({ id: "Remove the saved copy", message: "Remove the saved copy" }) : i18n._({ id: "Save on the hub", message: "Save on the hub" })}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => { window.location.assign(`/api/plugins/podcasts/stream/${encodeURIComponent(id)}?download=1`); }}>{i18n._({ id: "Download episode", message: "Download episode" })}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run("/api/plugins/podcasts/bookmark", { media_id: id })}>{i18n._({ id: "Bookmark", message: "Bookmark" })}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
