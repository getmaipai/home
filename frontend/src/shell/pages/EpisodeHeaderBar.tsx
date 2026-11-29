// EPISODE-BAR-01: the line above an episode's player: the show's name, linked to the show, to the right of the back button (on a phone too). The episode's
// 3-dot menu sits at the end of its title row (EpisodeMenu).
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { api } from "@/lib/api";

type Item = { id: string; show_id?: string; subtitle?: string };

export function EpisodeHeaderBar({ id }: { id: string }) {
  const key = ["podcasts", "episode-bar", id];
  const item = useQuery({ queryKey: key, enabled: id !== "", staleTime: 15_000, queryFn: async () => { const rows = await api.appData<Item | Item[]>("podcasts", "item", { scope: "item", id }); return Array.isArray(rows) ? rows[0] : rows; } });
  if (!id || !item.data?.show_id) return null;
  const row = item.data;
  return (
    <div data-slot="episode-header-bar" className="flex min-w-0 items-center gap-1 px-4 pt-2 max-sm:pr-4 max-sm:pl-16">
      <Button asChild variant="ghost" size="sm">
        <Link className="min-w-0 truncate font-semibold text-primary" to={`/apps/podcasts/show?id=${encodeURIComponent(row.show_id!)}`} state={{ pageState: { id: row.show_id } }}>{row.subtitle || i18n._({ id: "Show", message: "Show" })}</Link>
      </Button>
    </div>
  );
}
