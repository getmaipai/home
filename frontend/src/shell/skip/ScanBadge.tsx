import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { Badge } from "@maipai/ui/src/ui/badge";
import { skipWatchBusy } from "./skipPlan";
import { useSkipPlan } from "./useSkipPlan";

/** One word for where the ad scan is: Downloading (a scan still waiting for its turn reads the same, as downloading is its first step), Transcribing, Cleaning (finding the ads); null when nothing is running. */
export function scanWord(phase: string | undefined, stage: string | undefined): string | null {
  const step = (stage ?? "").toLowerCase();
  if (step.startsWith("download") || phase === "downloading" || phase === "waiting") return i18n._({ id: "Downloading", message: "Downloading" });
  if (step.startsWith("transcrib") || step.startsWith("listen") || phase === "listening") return i18n._({ id: "Transcribing", message: "Transcribing" });
  if (step.startsWith("finding") || step.startsWith("detect") || phase === "finding") return i18n._({ id: "Cleaning", message: "Cleaning" });
  return null;
}

/** The one-word status of the ad scan for the episode in the player (Downloading, Transcribing, Cleaning); nothing when no scan runs. */
export function ScanBadge({ id }: { id: string }) {
  const { plan, watch } = useSkipPlan(id);
  // A scan that a view just started is not on the Stack's list for a moment: read the plan again a few times so the badge appears without a reload.
  useEffect(() => {
    const timers = [2, 5, 10, 20].map((seconds) => setTimeout(() => window.dispatchEvent(new CustomEvent("podcast-skip-plan-updated")), seconds * 1000));
    return () => timers.forEach(clearTimeout);
  }, [id]);
  // The broom in the tool row is drawn from the episode's page data: read it again while a scan runs (and once more when it ends) so its ring and words follow the scan.
  const queryClient = useQueryClient();
  const busy = skipWatchBusy(watch);
  useEffect(() => {
    if (!busy) return;
    const refresh = () => void queryClient.invalidateQueries({ queryKey: ["schema-binding"] });
    const timer = setInterval(refresh, 5000);
    return () => { clearInterval(timer); refresh(); };
  }, [busy, queryClient]);
  const waitingOnFeed = watch?.phase === "waiting" && !!watch.reason;
  const word = waitingOnFeed ? i18n._({ id: "Not in feed", message: "Not in feed" }) : busy ? scanWord(watch?.phase, watch?.stage) : null;
  if (!word || !plan) return null;
  return (
    <span data-slot="scan-badge" className="inline-flex p-3">
      <Badge data-testid="scan-badge" role="status">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-primary-foreground motion-safe:animate-pulse" />
        {word}
      </Badge>
    </span>
  );
}
