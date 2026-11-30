// AD-SHEET-01: tapping the broom (an episode row, the player's tool row or the mini player) opens this one sheet: what was found, how long it is, and
// the two things a person can do about it. Opened by a window event so every place that draws the broom opens the same sheet.
import { useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@maipai/ui/src/ui/drawer";
import { EpisodeMarks, type EpisodeMark } from "@maipai/ui/src/primitives/EpisodeRow";
import { MediaHostContext } from "@maipai/ui/src/schema/mediaHost";
import { api } from "@/lib/api";
import { clock } from "@/shell/media/NowPlayingStage";
import { useSkipPlan } from "./useSkipPlan";
import { useSmoothProgress } from "./useSmoothProgress";
import { formatSkipDuration, skipSourceText, skipWatchBusy, type SkipPlan, type SkipRange, type SkipWatch } from "./skipPlan";

export const OPEN_AD_DETAILS = "podcast-ad-details";
/** Opens the ad details sheet for an episode (the broom's tap). */
export const openAdDetails = (episodeId: string): void => { window.dispatchEvent(new CustomEvent(OPEN_AD_DETAILS, { detail: { id: episodeId } })); };

const AD_KINDS = new Set(["ad", "sponsor", "bumper"]);
export const adRangesOf = (ranges: readonly SkipRange[]): SkipRange[] => ranges.filter((range) => AD_KINDS.has(range.kind) && range.status !== "held" && range.status !== "rejected");

export function AdDetailsHost() {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const open = (event: Event) => { const next = (event as CustomEvent<{ id?: string }>).detail?.id; if (next) setId(next); };
    window.addEventListener(OPEN_AD_DETAILS, open);
    return () => window.removeEventListener(OPEN_AD_DETAILS, open);
  }, []);
  return <div data-slot="ad-details-host">{id ? <AdDetailsSheet key={id} episodeId={id} onClose={() => setId(null)} /> : null}</div>;
}

function AdDetailsSheet({ episodeId, onClose }: { episodeId: string; onClose: () => void }) {
  const { plan, watch } = useSkipPlan(episodeId, { followReady: true });
  const host = useContext(MediaHostContext);
  const [busy, setBusy] = useState(false);
  const ads = plan ? adRangesOf(plan.ranges) : [];
  // Every break found, including the ones the person turned off, so each can be turned back on.
  const everyAd = plan ? plan.ranges.filter((range) => AD_KINDS.has(range.kind) && range.status !== "held") : [];
  const queryClient = useQueryClient();
  const episodeOff = plan?.local?.off === true;
  const setSkipping = async (change: { off: boolean } | { segment_id: string; rejected: boolean }) => {
    setBusy(true);
    try {
      await api.setPodcastEpisodeSkip(episodeId, change);
      window.dispatchEvent(new CustomEvent("podcast-skip-plan-updated"));
      // The broom on the page, the rows and the player read their marks from the page data: fetch it again so the colour follows the choice.
      await queryClient.invalidateQueries({ queryKey: ["schema-binding"] });
    } finally { setBusy(false); }
  };
  const total = ads.reduce((sum, range) => sum + Math.max(0, range.endSec - range.startSec), 0);
  const scanning = skipWatchBusy(watch);
  const summary = !plan ? i18n._({ id: "Checking this episode…", message: "Checking this episode…" })
    // A wait that has lasted says why (the server's sentence), so "Waiting" is never the whole answer.
    : scanning ? [watch?.stage ? `${watch.stage}${typeof watch.progress === "number" && watch.progress > 0 ? ` ${watch.progress}%` : ""}` : watch?.label || i18n._({ id: "Scanning for ads", message: "Scanning for ads" }), watch?.phase === "waiting" ? watch.reason : null].filter(Boolean).join(". ")
    : plan.state === "ready" || plan.state === "nothing_found"
      ? ads.length === 0 ? i18n._({ id: "No ads found in this episode.", message: "No ads found in this episode." })
        : i18n._({ id: "{count} ads, {length} in all", message: "{count} ads, {length} in all", values: { count: ads.length, length: formatSkipDuration(total) } })
      : watch?.phase === "failed" ? (watch.reason || i18n._({ id: "The ad scan could not finish.", message: "The ad scan could not finish." }))
      : i18n._({ id: "Not scanned for ads yet. Clean ads downloads the episode, reads it and finds the ads.", message: "Not scanned for ads yet. Clean ads downloads the episode, reads it and finds the ads." });
  const act = async (run: () => Promise<unknown>) => { setBusy(true); try { await run(); onClose(); } catch { setBusy(false); } };
  // Clean ads and Try again close the sheet at once; the request runs behind it, then the page data is read again so the broom on the page,
  // the rows and the mini player show the scan's progress straight away.
  const startScan = (run: () => Promise<unknown>) => {
    onClose();
    const refresh = () => { window.dispatchEvent(new CustomEvent("podcast-skip-plan-updated")); void queryClient.invalidateQueries({ queryKey: ["schema-binding"] }); };
    // The sheet is gone, so nothing else polls: read the marks again a few times while the hub takes the scan over, so the broom follows it.
    void run().catch(() => undefined).finally(() => { refresh(); for (const seconds of [2, 5, 10, 20, 40]) setTimeout(refresh, seconds * 1000); });
  };
  return (
    <div data-slot="ad-details-sheet">
    <Drawer open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DrawerContent data-testid="ad-details-sheet">
        <DrawerHeader>
          <DrawerTitle>{i18n._({ id: "Ads in this episode", message: "Ads in this episode" })}</DrawerTitle>
          <DrawerDescription>{summary}</DrawerDescription>
        </DrawerHeader>
        <div className="flex flex-col gap-3 overflow-y-auto px-4 pb-6">
          {everyAd.length > 0 ? (
            <ul className="flex flex-col gap-2" data-slot="ad-detail-list">
              {everyAd.map((range, index) => {
                const off = range.status === "rejected" || episodeOff;
                return (
                  <li key={range.id ?? `${range.startSec}-${index}`} className="flex items-center justify-between gap-3">
                    <span className={off ? "flex min-w-0 flex-col opacity-60" : "flex min-w-0 flex-col"}>
                      <span className="text-body tabular-nums">{clock(range.startSec)} – {clock(range.endSec)} <span className="text-muted-foreground">· {formatSkipDuration(range.endSec - range.startSec)}</span></span>
                      <span className="text-caption text-muted-foreground">{skipSourceText(range.source ?? "llm", range.confidence ?? 1)}</span>
                    </span>
                    <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void setSkipping({ segment_id: range.id ?? "", rejected: !off })}>{off ? i18n._({ id: "Skip this", message: "Skip this" }) : i18n._({ id: "Not an ad", message: "Not an ad" })}</Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {everyAd.length > 0 ? (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void setSkipping({ off: !episodeOff })}>
              {episodeOff ? i18n._({ id: "Skip ads in this episode", message: "Skip ads in this episode" }) : i18n._({ id: "Don't skip ads in this episode", message: "Don't skip ads in this episode" })}
            </Button>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {plan?.ad?.can_play_clean ? (
              <Button type="button" disabled={busy} onClick={() => void act(async () => { await host?.onPlay(`noads:${episodeId}`, { kind: "podcast_episode" }); })}>
                {i18n._({ id: "Play without ads", message: "Play without ads" })}
              </Button>
            ) : null}
            {plan?.ad?.can_analyse ? (
              <Button type="button" disabled={busy} onClick={() => startScan(() => api.analysePodcastEpisode(episodeId))}>
                {i18n._({ id: "Clean ads", message: "Clean ads" })}
              </Button>
            ) : null}
            {watch?.phase === "failed" ? (
              <Button type="button" variant="secondary" disabled={busy} onClick={() => startScan(() => api.retryPodcastSkip(episodeId))}>
                {i18n._({ id: "Try again", message: "Try again" })}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={onClose}>{i18n._({ id: "Close", message: "Close" })}</Button>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
    </div>
  );
}

/** The broom for an episode, worked out on the screen from its skip plan: the same five states the rows show (the server draws the rows' own). */
export function adMarkOf(plan: SkipPlan | null, watch: SkipWatch | null): EpisodeMark | null {
  if (!plan) return null;
  const ads = adRangesOf(plan.ranges);
  const found = ads.length;
  if (skipWatchBusy(watch)) return { id: "ads", icon: "broom", label: watch?.stage ? `${watch.stage}${typeof watch.progress === "number" && watch.progress > 0 ? ` ${watch.progress}%` : ""}` : i18n._({ id: "Scanning for ads", message: "Scanning for ads" }), tone: "muted", busy: true, ...(typeof watch?.progress === "number" ? { progress: watch.progress } : {}) };
  if (plan.state === "ready" || plan.state === "nothing_found") {
    if (found === 0) return { id: "ads", icon: "broom", label: i18n._({ id: "No ads found", message: "No ads found" }), tone: "muted" };
    const stripped = (plan.ad?.will_skip_seconds ?? 0) > 0;
    return { id: "ads", icon: "broom", label: stripped ? i18n._({ id: "Ads skipped. Tap for details", message: "Ads skipped. Tap for details" }) : i18n._({ id: "Ads found, not skipped. Tap for details", message: "Ads found, not skipped. Tap for details" }), tone: stripped ? "ok" : "warn", badge: found };
  }
  return { id: "ads", icon: "broom", label: i18n._({ id: "Not scanned for ads. Tap for details", message: "Not scanned for ads. Tap for details" }), tone: "muted", badge: "?" };
}

/** The broom on the mini player: tap opens the ad details sheet. */
export function AdMark({ plan, watch, episodeId }: { plan: SkipPlan | null; watch: SkipWatch | null; episodeId: string }) {
  const smooth = useSmoothProgress(watch?.progress, skipWatchBusy(watch));
  const base = adMarkOf(plan, watch);
  const mark = base && base.busy && smooth !== null ? { ...base, progress: smooth } : base;
  return mark ? <EpisodeMarks marks={[mark]} onMark={() => openAdDetails(episodeId)} /> : null;
}
