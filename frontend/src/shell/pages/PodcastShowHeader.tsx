import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { PodcastArt, useArtTint } from "@/shell/pages/PodcastArt";
import { getIcon } from "@maipai/ui/src/icons";
import { api, request } from "@/lib/api";
import { adTime } from "@/shell/pages/PodcastTimeSaved";
import { PodcastShowPlayback, type ShowPlayback } from "@/shell/pages/PodcastShowPlayback";

const CheckIcon = getIcon("check");
const PlusIcon = getIcon("plus");
const SkipIcon = getIcon("skip-forward");

type Show = { rating?: number | string; id: string; title: string; author?: string; genre?: string; description?: string; thumbnail?: string | null; followed?: boolean; can_follow?: boolean; feed_url?: string; playback?: ShowPlayback };

const post = (path: string, body: Record<string, unknown>) => request<unknown>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** The top of a show page, like Apple Podcasts: the art on the left, then the title, who makes it, its genre, a short blurb and the Follow and skip pills. */
export function PodcastShowHeader({ showId }: { showId: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [more, setMore] = useState(false);
  const show = useQuery({ queryKey: ["podcasts", "show-header", showId], queryFn: async () => (await api.appData<Show[]>("podcasts", "directory", { scope: "show", id: showId }))[0] ?? null, enabled: showId !== "", staleTime: 30_000 });
  const row = show.data;
  const count = useQuery({ queryKey: ["podcasts", "show-count", showId], queryFn: async () => (await api.appData<unknown[]>("podcasts", "directory", { scope: "show-episodes", id: showId })).length, enabled: showId !== "", staleTime: 60_000 });
  // AD-STATS-01: how much ad time players skipped in this show (or, before anyone has listened, how much the Stack found in its analysed episodes).
  const ads = useQuery({ queryKey: ["podcast-skip-summary"], queryFn: api.podcastSegmentsSummary, retry: false, staleTime: 30_000, enabled: showId !== "" });
  const headerRef = useRef<HTMLElement>(null);
  useArtTint(row?.thumbnail, headerRef);
  if (show.isSuccess && !row) return <p className="px-4 pt-6 text-body text-muted-foreground">{i18n._({ id: "This show is no longer available. Search for it again or choose another show.", message: "This show is no longer available. Search for it again or choose another show." })}</p>;
  if (!row) return null;
  const refresh = async () => { await queryClient.invalidateQueries(); };
  const follow = async () => { await post("/api/plugins/podcasts/directory/add", { url: row.feed_url }); await refresh(); };
  const unfollow = async () => { setConfirming(false); await post("/api/plugins/podcasts/directory/remove", { source_id: row.id }); await refresh(); };
  const episodes = count.data ? (count.data === 1 ? i18n._({ id: "1 Episode", message: "1 Episode" }) : i18n._({ id: "{count} Episodes", message: "{count} Episodes", values: { count: count.data } })) : "";
  const adShow = ads.data?.shows.find((entry) => entry.show_id === showId);
  const adLine = !adShow ? "" : adShow.played_seconds > 0 ? i18n._({ id: "Skipped {time} of ads in this show", message: "Skipped {time} of ads in this show", values: { time: adTime(adShow.played_seconds) } }) : adShow.seconds_saved > 0 ? i18n._({ id: "{time} of ads found in its analysed episodes", message: "{time} of ads found in its analysed episodes", values: { time: adTime(adShow.seconds_saved) } }) : "";
  const meta = [row.author, row.genre, episodes, row.rating ? `★ ${row.rating}` : ""].filter(Boolean).join(" · ");
  return <header ref={headerRef} data-slot="podcast-show-header" className="flex flex-col gap-4 bg-gradient-to-b from-muted to-background px-4 pb-4 pt-6 sm:flex-row sm:items-end">
    <PodcastArt src={row.thumbnail} title={row.title} className="size-36 shrink-0 rounded-2xl shadow-lg sm:size-44" />
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      <h1 className="text-title font-bold text-foreground">{row.title}</h1>
      {meta ? <p className="text-body text-muted-foreground">{meta}</p> : null}
      {adLine ? <p className="text-body text-muted-foreground" data-testid="show-ad-line">{adLine}</p> : null}
      {row.description ? <div>
        <p className={more ? "text-body text-foreground" : "line-clamp-3 text-body text-foreground"}>{row.description}</p>
        {row.description.length > 180 ? <button type="button" className="text-body font-medium text-primary" onClick={() => setMore(!more)}>{more ? i18n._({ id: "less", message: "less" }) : i18n._({ id: "more", message: "more" })}</button> : null}
      </div> : null}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {row.followed
          ? confirming
            ? <><Button type="button" variant="destructive" onClick={unfollow}>{i18n._({ id: "Unfollow", message: "Unfollow" })}</Button><Button type="button" variant="secondary" onClick={() => setConfirming(false)}>{i18n._({ id: "Keep following", message: "Keep following" })}</Button></>
            : <Button type="button" variant="secondary" onClick={() => setConfirming(true)}><CheckIcon aria-hidden="true" className="size-4" />{i18n._({ id: "Following", message: "Following" })}</Button>
          : row.can_follow ? <Button type="button" onClick={follow}><PlusIcon aria-hidden="true" className="size-4" />{i18n._({ id: "Follow", message: "Follow" })}</Button> : null}
        {row.followed ? <Button type="button" variant="secondary" onClick={() => navigate("/apps/podcasts/skip", { state: { pageState: { show: row.id } } })}><SkipIcon aria-hidden="true" className="size-4" />{i18n._({ id: "Skip settings", message: "Skip settings" })}</Button> : null}
        {row.followed && row.playback ? <PodcastShowPlayback sourceId={row.id} playback={row.playback} onSaved={refresh} /> : null}
      </div>
    </div>
  </header>;
}
