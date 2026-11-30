// AD-MENU-01: tapping the broom (an episode row, the player's tool row or the mini player) opens this small menu where the tap was: Clean ads (find the ads), Play with ads,
// Play without ads. Where the ads are is on the timeline, colour coded; nothing here lists them. Opened by a window event so every place that draws the broom opens the same menu.
import { useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import { i18n } from "@lingui/core";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { EpisodeMarks, type EpisodeMark } from "@maipai/ui/src/primitives/EpisodeRow";
import { MediaHostContext } from "@maipai/ui/src/schema/mediaHost";
import { api } from "@/lib/api";
import { useSkipPlan } from "./useSkipPlan";
import { useSmoothProgress } from "./useSmoothProgress";
import { PLAY_WITHOUT_ADS } from "./playSkip";
import { formatSkipDuration, skipWatchBusy, type SkipPlan, type SkipRange, type SkipWatch } from "./skipPlan";

export const OPEN_AD_DETAILS = "podcast-ad-details";
/** Opens the ad details sheet for an episode (the broom's tap). */
export const openAdDetails = (episodeId: string): void => { window.dispatchEvent(new CustomEvent(OPEN_AD_DETAILS, { detail: { id: episodeId } })); };

const AD_KINDS = new Set(["ad", "sponsor", "bumper"]);
export const adRangesOf = (ranges: readonly SkipRange[]): SkipRange[] => ranges.filter((range) => AD_KINDS.has(range.kind) && range.status !== "held" && range.status !== "rejected");

// Where the menu opens: under the broom that was tapped, the way the episode's 3-dot menu opens under its button (so the two menus look and sit alike). The box of the
// last tapped broom is remembered; for a tap that was not on a broom, the place of the tap.
type Box = { x: number; y: number; w: number; h: number };
const lastBox: Box = { x: 0, y: 0, w: 1, h: 1 };
if (typeof window !== "undefined") window.addEventListener("pointerdown", (event) => {
  const broom = event.target instanceof Element ? event.target.closest('[data-mark="ads"]') : null;
  const rect = broom?.getBoundingClientRect();
  if (rect) { lastBox.x = rect.left; lastBox.y = rect.top; lastBox.w = rect.width; lastBox.h = rect.height; }
  else { lastBox.x = event.clientX; lastBox.y = event.clientY; lastBox.w = 1; lastBox.h = 1; }
}, true);

export function AdDetailsHost() {
  const [id, setId] = useState<string | null>(null);
  const [at, setAt] = useState<Box>({ x: 0, y: 0, w: 1, h: 1 });
  useEffect(() => {
    const open = (event: Event) => { const next = (event as CustomEvent<{ id?: string }>).detail?.id; if (next) { setAt({ ...lastBox }); setId(next); } };
    window.addEventListener(OPEN_AD_DETAILS, open);
    return () => window.removeEventListener(OPEN_AD_DETAILS, open);
  }, []);
  return <div data-slot="ad-details-host">{id ? <AdMenu key={id} episodeId={id} at={at} onClose={() => setId(null)} /> : null}</div>;
}

function AdMenu({ episodeId, at, onClose }: { episodeId: string; at: Box; onClose: () => void }) {
  const { plan, watch } = useSkipPlan(episodeId);
  const host = useContext(MediaHostContext);
  const queryClient = useQueryClient();
  // Clean ads and Try again close the menu at once; the request runs behind it, then the page data is read again a few times so the broom shows the scan.
  const startScan = (run: () => Promise<unknown>) => {
    onClose();
    const refresh = () => { window.dispatchEvent(new CustomEvent("podcast-skip-plan-updated")); void queryClient.invalidateQueries({ queryKey: ["schema-binding"] }); };
    void run().catch(() => undefined).finally(() => { refresh(); for (const seconds of [2, 5, 10, 20, 40]) setTimeout(refresh, seconds * 1000); });
  };
  // The total ad time found, in one line at the top; where the ads are is on the timeline.
  const ads = plan ? adRangesOf(plan.ranges) : [];
  const total = ads.reduce((sum, range) => sum + Math.max(0, range.endSec - range.startSec), 0);
  // What the scan is doing now (the step and how far it is), or why it stopped; otherwise the total ad time found.
  const activity = skipWatchBusy(watch) ? [watch?.stage ? `${watch.stage}${typeof watch.progress === "number" && watch.progress > 0 ? ` ${watch.progress}%` : ""}` : watch?.label || i18n._({ id: "Scanning for ads", message: "Scanning for ads" }), watch?.phase === "waiting" ? watch.reason : null].filter(Boolean).join(". ")
    : watch?.phase === "failed" ? (watch.reason || i18n._({ id: "The ad scan could not finish.", message: "The ad scan could not finish." })) : null;
  const summary = activity ?? (!plan ? null
    : plan.state === "ready" || plan.state === "nothing_found"
      ? ads.length === 0 ? i18n._({ id: "No ads found in this episode.", message: "No ads found in this episode." })
        : i18n._({ id: "{count} ads, {length} in all", message: "{count} ads, {length} in all", values: { count: ads.length, length: formatSkipDuration(total) } })
      : null);
  const play = (id: string) => { onClose(); void Promise.resolve(host?.onPlay(id, { kind: "podcast_episode" })).catch(() => undefined); };
  return (
    <DropdownMenu open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DropdownMenuTrigger asChild><span aria-hidden="true" style={{ position: "fixed", left: at.x, top: at.y, width: at.w, height: at.h, pointerEvents: "none" }} /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="ad-menu">
        {summary || !plan ? <DropdownMenuGroup><DropdownMenuLabel>{summary ?? i18n._({ id: "Checking this episode…", message: "Checking this episode…" })}</DropdownMenuLabel></DropdownMenuGroup> : null}
        {plan?.ad?.can_analyse ? <DropdownMenuItem onSelect={() => startScan(() => api.analysePodcastEpisode(episodeId))}>{i18n._({ id: "Clean ads", message: "Clean ads" })}</DropdownMenuItem> : null}
        {watch?.phase === "failed" ? <DropdownMenuItem onSelect={() => startScan(() => api.retryPodcastSkip(episodeId))}>{i18n._({ id: "Try again", message: "Try again" })}</DropdownMenuItem> : null}
        {plan ? <DropdownMenuItem onSelect={() => play(episodeId)}>{i18n._({ id: "Play with ads", message: "Play with ads" })}</DropdownMenuItem> : null}
        {plan?.ad?.can_play_clean ? <DropdownMenuItem onSelect={() => play(`${PLAY_WITHOUT_ADS}${episodeId}`)}>{i18n._({ id: "Play without ads", message: "Play without ads" })}</DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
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
