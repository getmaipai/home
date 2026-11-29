// EPISODE-BAR-01: the line above an episode's player: a way back to its show (name and arrow), and a 3-dot menu holding what used to be three pill buttons under
// the player (Add to queue, Save on the hub, Bookmark).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { getIcon } from "@maipai/ui/src/icons";
import { api, request } from "@/lib/api";

const BackIcon = getIcon("chevron-left");
const MoreIcon = getIcon("more-horizontal");

type Item = { id: string; show_id?: string; subtitle?: string; queued?: boolean; saved?: boolean };

const post = (path: string, body: Record<string, unknown>) => request<unknown>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export function EpisodeHeaderBar({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const key = ["podcasts", "episode-bar", id];
  const item = useQuery({ queryKey: key, enabled: id !== "", staleTime: 15_000, queryFn: async () => { const rows = await api.appData<Item | Item[]>("podcasts", "item", { scope: "item", id }); return Array.isArray(rows) ? rows[0] : rows; } });
  if (!id || !item.data) return null;
  const row = item.data;
  const run = async (path: string, body: Record<string, unknown>) => { try { await post(path, body); } finally { await queryClient.invalidateQueries({ queryKey: key }); } };
  return (
    <div data-slot="episode-header-bar" className="flex min-w-0 items-center gap-1 px-4 pt-2">
      {row.show_id ? (
        <Button asChild variant="ghost" size="sm">
          <Link className="min-w-0 truncate font-semibold text-primary" to={`/apps/podcasts/show?id=${encodeURIComponent(row.show_id)}`} state={{ pageState: { id: row.show_id } }}><BackIcon aria-hidden="true" />{row.subtitle || i18n._({ id: "Show", message: "Show" })}</Link>
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={i18n._({ id: "More actions for this episode", message: "More actions for this episode" })}><MoreIcon aria-hidden="true" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void run("/api/plugins/podcasts/queue", { media_id: id, on: !row.queued })}>{row.queued ? i18n._({ id: "Remove from queue", message: "Remove from queue" }) : i18n._({ id: "Add to queue", message: "Add to queue" })}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void run("/api/plugins/podcasts/save", { media_id: id, on: !row.saved })}>{row.saved ? i18n._({ id: "Remove the saved copy", message: "Remove the saved copy" }) : i18n._({ id: "Save on the hub", message: "Save on the hub" })}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => { window.location.assign(`/api/plugins/podcasts/stream/${encodeURIComponent(id)}?download=1`); }}>{i18n._({ id: "Download episode", message: "Download episode" })}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void run("/api/plugins/podcasts/bookmark", { media_id: id })}>{i18n._({ id: "Bookmark", message: "Bookmark" })}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
