import { useContext, useEffect, useRef } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { MediaHostContext } from "@maipai/ui/src/schema/mediaHost";
import { useSkipPlan } from "./useSkipPlan";
import { skipWatchBusy, type SkipWatch } from "./skipPlan";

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

/** The episode page keeps no status text: the broom and its sheet say where the scan stands. This only opens the episode again when a scan that was running while it
 * was open finishes (SKIP-LIVE-01), so the player takes the finished plan and the saved copy it was made from; a player keeps the plan it started with on purpose. */
export function EpisodeSkipPrep({ id }: { id: string }) {
  const skip = useSkipPlan(id || null, { followReady: true });
  const host = useContext(MediaHostContext);
  const wasBusy = useRef(false);
  const busyNow = skipWatchBusy(skip.watch);
  useEffect(() => {
    if (wasBusy.current && !busyNow && skip.watch?.phase === "ready" && id && !host?.playback?.isPlaying(id)) window.location.reload();
    wasBusy.current = busyNow;
  }, [busyNow, skip.watch?.phase, id, host]);
  return null;
}
