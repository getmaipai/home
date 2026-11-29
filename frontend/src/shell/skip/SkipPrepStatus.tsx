import { useContext, useEffect, useRef } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { MediaHostContext } from "@maipai/ui/src/schema/mediaHost";
import { useToast } from "@maipai/ui/src/primitives/Toast";
import { clock } from "@/shell/media/NowPlayingStage";
import { useSkipPlan } from "./useSkipPlan";
import { formatSkipDuration, skipWatchBusy, type SkipAdInfo, type SkipWatch } from "./skipPlan";
import { ANALYSE_THEN_PLAY, PLAY_WITHOUT_ADS, useAnalyseThenPlay, useAdSaved } from "./playSkip";

/** Calm words for where an episode's ad-skip preparation stands. The Stack's percent is within the current step. */
export function skipWatchLabel(watch: SkipWatch): string {
  const percent = watch.percent;
  switch (watch.phase) {
    case "waiting": return i18n._({ id: "Starting", message: "Starting" });
    case "downloading": return percent === null ? i18n._({ id: "Downloading", message: "Downloading" }) : i18n._({ id: "Downloading {percent}%", message: "Downloading {percent}%", values: { percent } });
    case "listening": return percent === null ? i18n._({ id: "Listening for ads", message: "Listening for ads" }) : i18n._({ id: "Listening for ads {percent}%", message: "Listening for ads {percent}%", values: { percent } });
    case "finding": return i18n._({ id: "Finding ads", message: "Finding ads" });
    case "ready": return i18n._({ id: "Ready", message: "Ready" });
    case "failed": return i18n._({ id: "Couldn't finish", message: "Couldn't finish" });
  }
}

/** A thin bar (a full, gently pulsing one while the step reports no percent) beside the label, and Try again when the Stack could not finish. */
export function SkipPrepStatus({ watch, onRetry, showReady = false }: { watch: SkipWatch | null | undefined; onRetry?: () => void; showReady?: boolean }) {
  if (!watch || (watch.phase === "ready" && !showReady)) return null;
  const label = skipWatchLabel(watch);
  const working = watch.phase !== "ready" && watch.phase !== "failed";
  const determinate = working && watch.percent !== null && (watch.phase === "downloading" || watch.phase === "listening");
  return <span role="status" aria-live="polite" data-testid="skip-prep" data-phase={watch.phase} className="flex items-center gap-2 pe-2 text-body text-muted-foreground">
    {working ? <span role="progressbar" aria-label={label} {...(determinate ? { "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": watch.percent ?? 0 } : {})} className="relative block h-1 w-16 overflow-hidden rounded-full bg-muted">
      <span className={determinate ? "absolute inset-y-0 start-0 bg-primary" : "absolute inset-0 animate-pulse bg-primary/60"} style={determinate ? { width: `${watch.percent}%` } : undefined} />
    </span> : null}
    <span>{label}</span>
    {watch.phase === "failed" && watch.can_retry && onRetry ? <Button type="button" variant="outline" size="sm" onClick={onRetry}>{i18n._({ id: "Try again", message: "Try again" })}</Button> : null}
  </span>;
}

/** The one line about ads in an episode: what was skipped, what will be skipped, or how much of the length is ads. Empty when none were found. */
export function adLineOf(ad: SkipAdInfo | undefined, skippedNow?: number): string {
  if (!ad) return "";
  const skipped = skippedNow ?? ad.skipped_seconds;
  if (skipped > 0) return i18n._({ id: "Skipped {time} of ads", message: "Skipped {time} of ads", values: { time: clock(skipped) } });
  if (ad.found_seconds <= 0) return "";
  const ads = formatSkipDuration(ad.found_seconds);
  if (ad.will_skip_seconds > 0) return i18n._({ id: "{ads} of ads will be skipped", message: "{ads} of ads will be skipped", values: { ads: formatSkipDuration(ad.will_skip_seconds) } });
  const length = ad.duration_s ? formatSkipDuration(ad.duration_s) : "";
  return length ? i18n._({ id: "{length}, {ads} of ads", message: "{length}, {ads} of ads", values: { length, ads } }) : i18n._({ id: "{ads} of ads", message: "{ads} of ads", values: { ads } });
}

/** The episode page's ad block under the player: where preparation stands, how much of the episode is ads (or was skipped), and the two buttons for a person
 * whose default is to hear the ads: Play without ads (this play only) and, for an episode nobody has analysed, Analyse and skip ads. Nothing when there is nothing to say. */
export function EpisodeSkipPrep({ id }: { id: string }) {
  const skip = useSkipPlan(id || null, { followReady: true });
  const host = useContext(MediaHostContext);
  const { push } = useToast();
  const waiting = useAnalyseThenPlay().includes(id);
  const saved = useAdSaved(id || null, skip.plan?.ad?.skipped_seconds);
  // SKIP-LIVE-01: when the scan finishes while this episode is open and not playing, open it again so the player takes the finished plan and the saved copy it was made
  // from (a player keeps the plan it started with on purpose, so a stream is never cut by a plan made for different bytes); no page refresh by hand.
  const wasBusy = useRef(false);
  const busyNow = skipWatchBusy(skip.watch);
  useEffect(() => {
    if (wasBusy.current && !busyNow && skip.watch?.phase === "ready" && id && !host?.playback?.isPlaying(id)) window.location.reload();
    wasBusy.current = busyNow;
  }, [busyNow, skip.watch?.phase, id, host]);
  const ad = skip.plan?.ad;
  const line = adLineOf(ad, saved);
  const canPlayClean = !!ad?.can_play_clean && skip.plan?.state === "ready";
  const canAnalyse = !!ad?.can_analyse && !skip.watch;
  // The broom says where the ads stand and its sheet has the buttons; this line is only for work in progress or a failure (not "Ready", not the ad total).
  if (!skip.watch || skip.watch.phase === "ready") return null;
  const start = async (prefix: string, after?: () => void) => {
    try { await host?.onPlay(`${prefix}${id}`, { kind: "podcast_episode" }); after?.(); }
    catch { push(i18n._({ id: "This did not start. Check your connection and try again.", message: "This did not start. Check your connection and try again." })); }
  };
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-2" data-testid="episode-ads">
    <SkipPrepStatus watch={skip.watch} onRetry={() => void skip.retry()} />
    {skip.watch?.phase === "waiting" && skip.watch.reason ? <span className="basis-full text-body text-muted-foreground" data-testid="episode-ad-wait">{skip.watch.reason}</span> : null}
    {line ? <span className="text-body text-muted-foreground" data-testid="episode-ad-line">{line}</span> : null}
    {canPlayClean ? <Button type="button" variant="secondary" size="sm" disabled={!host} onClick={() => void start(PLAY_WITHOUT_ADS)}>{i18n._({ id: "Play without ads", message: "Play without ads" })}</Button> : null}
    {canAnalyse ? <Button type="button" variant="outline" size="sm" disabled={!host || waiting} onClick={() => void start(ANALYSE_THEN_PLAY, () => void skip.refresh(true))}>{i18n._({ id: "Analyse and skip ads", message: "Analyse and skip ads" })}</Button> : null}
    {waiting ? <span className="text-body text-muted-foreground">{i18n._({ id: "It will start without ads when it is ready.", message: "It will start without ads when it is ready." })}</span> : null}
  </div>;
}
