import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { api, type Roster } from "@/lib/api";
import { formatRelative, formatUnit } from "@/lib/format";
import { formatSkipDuration } from "@/shell/skip/skipPlan";
import { Card, CardContent, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { Alert, AlertDescription } from "@maipai/ui/src/dashboard/components/ui/alert";
import { isMinor } from "@/lib/audience";

/** A length for a total: "0 min" rather than nothing when no time was counted. */
export const adTime = (seconds: number): string => formatSkipDuration(seconds) || formatUnit(0, "minute", { maximumFractionDigits: 0 });

/** AD-STATS-01: the household's ad numbers on the Podcasts Stats page, two kinds kept apart and each said in words. "Skipped" is counted from the ad breaks
 * players really jumped over while someone listened; "found" is the ad time the Stack detected in analysed episodes, played or not. */
export function PodcastTimeSaved({ person }: { person: Roster }) {
  const query = useQuery({ queryKey: ["podcast-skip-summary"], queryFn: api.podcastSegmentsSummary, retry: false });
  if (query.isPending) return <p role="status">{i18n._({ id: "Loading ad time", message: "Loading ad time" })}</p>;
  if (query.isError) return <section><Alert variant="destructive"><AlertDescription>{i18n._({ id: "Ad time could not be loaded. Check your connection and reload to try again.", message: "Ad time could not be loaded. Check your connection and reload to try again." })}</AlertDescription></Alert></section>;
  const data = query.data;
  const canSeeShows = !isMinor(person);
  const played = data?.played, found = data?.found;
  const title = i18n._({ id: "Ads skipped", message: "Ads skipped" });
  if (!data || (!played?.all_time && !found?.seconds)) return <section><Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><p className="text-body text-muted-foreground">{i18n._({ id: "No ads skipped yet. When an episode's ads are found and skipped, the time shows here.", message: "No ads skipped yet. When an episode's ads are found and skipped, the time shows here." })}</p></CardContent></Card></section>;
  const showRows = data.shows.filter((show) => show.played_seconds > 0 || show.seconds_saved > 0);
  return <section><Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><div className="flex flex-col gap-3">
    <dl className="grid grid-cols-3 gap-3" data-testid="ad-played">
      <div><dt className="text-body text-muted-foreground">{i18n._({ id: "This week", message: "This week" })}</dt><dd className="text-title font-semibold">{adTime(played?.this_week ?? 0)}</dd></div>
      <div><dt className="text-body text-muted-foreground">{i18n._({ id: "This month", message: "This month" })}</dt><dd className="text-title font-semibold">{adTime(played?.this_month ?? 0)}</dd></div>
      <div><dt className="text-body text-muted-foreground">{i18n._({ id: "All time", message: "All time" })}</dt><dd className="text-title font-semibold">{adTime(played?.all_time ?? 0)}</dd></div>
    </dl>
    <p className="text-caption text-muted-foreground">{i18n._({ id: "Counted from the ad breaks your household's players skipped while someone listened.", message: "Counted from the ad breaks your household's players skipped while someone listened." })}</p>
    {found && found.seconds > 0 ? <div className="flex flex-col gap-1 border-t pt-3" data-testid="ad-found">
      <p className="text-body">{i18n._({ id: "{time} of ads found in {count, plural, one {# analysed episode} other {# analysed episodes}}", message: "{time} of ads found in {count, plural, one {# analysed episode} other {# analysed episodes}}", values: { time: adTime(found.seconds), count: found.episodes } })}</p>
      <p className="text-caption text-muted-foreground">{i18n._({ id: "Counted from the ads found in saved episodes, whether or not anyone played them.", message: "Counted from the ads found in saved episodes, whether or not anyone played them." })}</p>
    </div> : null}
    {canSeeShows && showRows.length ? <ul className="flex flex-col gap-2 border-t pt-3">{showRows.map((show) => <li key={show.show_id} className="flex justify-between gap-3 text-body"><span className="min-w-0 truncate">{show.show}</span><span className="shrink-0 text-muted-foreground">{show.played_seconds > 0 ? i18n._({ id: "{time} skipped", message: "{time} skipped", values: { time: adTime(show.played_seconds) } }) : i18n._({ id: "{time} found", message: "{time} found", values: { time: adTime(show.seconds_saved) } })}</span></li>)}</ul> : null}
    {canSeeShows && data.episodes[0] ? <p className="text-caption text-muted-foreground">{i18n._({ id: "Last processed {when}", message: "Last processed {when}", values: { when: formatRelative(data.episodes.map((row) => row.updated_at).sort().at(-1)!) } })}</p> : null}
  </div></CardContent></Card></section>;
}
