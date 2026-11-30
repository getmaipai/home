// EPISODE-BAR-01: the line above an episode's player: the show's name, linked to the show, to the right of the back button (on a phone too). The episode's
// 3-dot menu sits at the end of its title row (EpisodeMenu).
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { i18n } from "@lingui/core";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import { api } from "@/lib/api";
import { skipWatchBusy } from "@/shell/skip/skipPlan";
import { useSkipPlan } from "@/shell/skip/useSkipPlan";

const ChevronIcon = getIcon("chevron-right");

/** One word for where the ad scan is: Downloading, Transcribing, Cleaning (finding the ads), Starting; null when nothing is running. */
export function scanWord(phase: string | undefined, stage: string | undefined): string | null {
  const step = (stage ?? "").toLowerCase();
  if (step.startsWith("download") || phase === "downloading") return i18n._({ id: "Downloading", message: "Downloading" });
  if (step.startsWith("transcrib") || step.startsWith("listen") || phase === "listening") return i18n._({ id: "Transcribing", message: "Transcribing" });
  if (step.startsWith("finding") || step.startsWith("detect") || phase === "finding") return i18n._({ id: "Cleaning", message: "Cleaning" });
  if (phase === "waiting") return i18n._({ id: "Starting", message: "Starting" });
  return null;
}

type Item = { id: string; show_id?: string; subtitle?: string };

export function EpisodeHeaderBar({ id }: { id: string }) {
  const key = ["podcasts", "episode-bar", id];
  const { plan, watch } = useSkipPlan(id || null);
  // A scan that a view just started is not on the Stack's list for a moment: read the plan again a few times so the badge appears without a reload.
  useEffect(() => {
    if (!id) return;
    const timers = [2, 5, 10, 20].map((seconds) => setTimeout(() => window.dispatchEvent(new CustomEvent("podcast-skip-plan-updated")), seconds * 1000));
    return () => timers.forEach(clearTimeout);
  }, [id]);
  const word = skipWatchBusy(watch) ? scanWord(watch?.phase, watch?.stage) : null;
  const item = useQuery({ queryKey: key, enabled: id !== "", staleTime: 15_000, queryFn: async () => { const rows = await api.appData<Item | Item[]>("podcasts", "item", { scope: "item", id }); return Array.isArray(rows) ? rows[0] : rows; } });
  if (!id || !item.data?.show_id) return null;
  const row = item.data;
  return (
    <div data-slot="episode-header-bar" className="flex min-w-0 items-center justify-between gap-1 px-4 pt-2 max-sm:pr-4 max-sm:pl-16">
      <Button asChild variant="ghost" size="sm">
        <Link className="min-w-0 gap-1 text-row font-semibold text-primary" to={`/apps/podcasts/show?id=${encodeURIComponent(row.show_id!)}`} state={{ pageState: { id: row.show_id } }}>
          <span className="min-w-0 truncate">{row.subtitle || i18n._({ id: "Show", message: "Show" })}</span>
          <ChevronIcon aria-hidden="true" className="size-4 shrink-0" />
        </Link>
      </Button>
      {word && plan ? (
        <Badge data-testid="scan-badge" role="status">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-primary-foreground motion-safe:animate-pulse" />
          {word}
        </Badge>
      ) : null}
    </div>
  );
}
