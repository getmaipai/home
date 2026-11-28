import { i18n } from "@lingui/core";
// MEDIA-VIZ-01: the one mini player for all media (music, videos, podcasts, books), pinned to the bottom of everything right of the rail
// on every page, not only inside a media app. It shows what the media host holds once the person has started it, except on the page that
// is playing that same item. Audio gets a soft audio-reactive strip and a Now playing stage; video gets Picture in picture and Full screen.
// The kit Player's `mini` layout is the bar itself, as shipped; this file only places it and adds the actions. The kit's docked bar sits
// at z-30, so the art wash and the visualizer strip draw above it (z-40) and let clicks through.
import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Player } from "@maipai/ui/src/primitives/Player";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import { api } from "@/lib/api";
import { isMediaPlayPage, mediaAppOfPath, playPageOf } from "@/shell/mediaApps";
import { storyIdOfListen } from "@/shell/newsListen";
import { liveStationIdOf } from "@/shell/radioLive";
import { useMediaDock, type HoistedMedia } from "@/shell/mediaHost";
import { AudioVisualizer, useVisualizerEnabled, useVisualizerPref } from "@/shell/media/AudioVisualizer";
import { NowPlayingStage } from "@/shell/media/NowPlayingStage";
import { useIsPlaying, useMediaAnalyser, useMediaTime } from "@/shell/media/useMediaAnalyser";
import { Slider } from "@maipai/ui/src/dashboard/components/ui/slider";
import { VisualizerMenu } from "@/shell/media/VisualizerMenu";
import { SleepMenu } from "@/shell/media/SleepMenu";
import { clock } from "@/shell/media/NowPlayingStage";
import { useArtPalette } from "@/lib/media/artPalette";
import { START_GIVE_UP_MS, useMediaLoading } from "@/lib/media/mediaLoading";
import { Spinner } from "@maipai/ui/src/dashboard/components/ui/spinner";
import { SkipTrack, SkippedPill, SkipButton } from "@/shell/skip/SkipControls";
import { useSkipPlan } from "@/shell/skip/useSkipPlan";
import { AdMark } from "@/shell/skip/AdDetailsSheet";
import { SkipPrepStatus } from "@/shell/skip/SkipPrepStatus";
import { applySkip, sectionAt, type SkipRange } from "@/shell/skip/skipPlan";
import { useAdSaved, useSkipAdsThisPlay, withAdsSkipped } from "@/shell/skip/playSkip";

/** True when the person is on the page that plays `held` right now (its watch, play, listen or read page). */
export function onPlayPageOf(held: HoistedMedia, pathname: string, search: string, stateId: string | undefined): boolean {
  const app = mediaAppOfPath(pathname);
  if (app !== held.appId) return false;
  const page = pathname.split("/")[3] || "index";
  // A station's page has no player of its own (it is a billboard and shelves), so the bar stays up while its sound plays.
  if (app === "audio" && page === "station") return false;
  if (!isMediaPlayPage(app, page)) return false;
  const id = new URLSearchParams(search).get("id") ?? stateId;
  return id === held.id || (app === "books" && page === "listen");
}

/** MINI-FULL-01 (owner, 2026-11-28): the mini bar and a full player never show together. One media element can sit in one
 * player only, so a bar over a page player left the page's Play button stale. Any full (video or audio layout) player on the
 * page means the page is the player and the bar steps aside. */
const FULL_PLAYER = '[data-slot="player"]:not([data-layout="mini"])';
export function useFullPlayerOnPage(): boolean {
  const [present, setPresent] = useState(() => typeof document !== "undefined" && document.querySelector(FULL_PLAYER) !== null);
  useEffect(() => {
    const check = () => setPresent(document.querySelector(FULL_PLAYER) !== null);
    check();
    const watcher = new MutationObserver(check);
    watcher.observe(document.body, { childList: true, subtree: true });
    return () => watcher.disconnect();
  }, []);
  return present;
}

/** Video plays in a hidden element under the mini layout; for Picture in picture or Full screen it is shown for as long as the browser holds it. */
async function withVideoShown(el: HTMLMediaElement, enter: () => Promise<unknown>, leaveEvent: "leavepictureinpicture" | "fullscreenchange") {
  const before = el.style.display;
  el.style.display = "";
  const restore = () => {
    if (leaveEvent === "fullscreenchange" && document.fullscreenElement) return;
    el.style.display = before;
    el.removeEventListener(leaveEvent, restore);
    if (leaveEvent === "fullscreenchange") document.removeEventListener("fullscreenchange", restore);
  };
  try {
    await enter();
    if (leaveEvent === "fullscreenchange") document.addEventListener("fullscreenchange", restore);
    else el.addEventListener(leaveEvent, restore);
  } catch {
    el.style.display = before;
  }
}

export function GlobalMiniPlayer() {
  const dock = useMediaDock();
  const held = dock.current;
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const [stage, setStage] = useState(false);
  const variant = useVisualizerPref();
  const vizOn = useVisualizerEnabled();
  const isAudio = held?.kind === "audio";
  const palette = useArtPalette(isAudio ? held?.poster ?? null : null);
  const getAnalyser = useMediaAnalyser(held?.el ?? null, isAudio);
  const playing = useIsPlaying(held?.el ?? null);
  const { position, duration } = useMediaTime(held?.el ?? null);
  const liveHeld = held ? liveStationIdOf(held.src) !== null : false;
  const waiting = useMediaLoading(held?.el ?? null, liveHeld ? START_GIVE_UP_MS : null);
  const closeStage = useCallback(() => setStage(false), []);
  const stateId = (state as { pageState?: { id?: string } } | null)?.pageState?.id;
  // Hooks stay above the early return below so their order never changes between renders.
  const skip = useSkipPlan(held?.appId === "podcasts" ? held.id : null);
  const [skipped, setSkipped] = useState<SkipRange | null>(null);
  // AD-STATS-01: "Skip ads this time" turns skipping on for this play only (nothing in settings changes); "Saved 6:12" is the ad time skipped in this episode so far.
  const podcastId = held?.appId === "podcasts" ? held.id : null;
  const [adsThisPlay, setAdsThisPlay] = useSkipAdsThisPlay(podcastId);
  const adSaved = useAdSaved(podcastId, skip.plan?.ad?.skipped_seconds);
  const shownPlan = adsThisPlay ? withAdsSkipped(skip.plan) ?? null : skip.plan;
  const el = held?.el ?? null;
  useEffect(() => {
    if (!el || held?.appId !== "podcasts") return;
    const announce = (event: Event) => { const detail = (event as CustomEvent<SkipRange & { savedSeconds?: number }>).detail; if (detail) setSkipped({ ...detail, endSec: detail.startSec + (detail.savedSeconds ?? detail.endSec - detail.startSec) }); };
    el.addEventListener("podcast-skip-announced", announce);
    return () => el.removeEventListener("podcast-skip-announced", announce);
  }, [el, held?.appId]);
  const fullPlayerOnPage = useFullPlayerOnPage();
  if (!held || !held.started || fullPlayerOnPage || onPlayPageOf(held, pathname, search, stateId)) return null;

  const PipIcon = getIcon("picture-in-picture"), FullIcon = getIcon("maximize");
  const playerEl = held.el;
  const activeRange = held.appId === "podcasts" ? applySkip(shownPlan, position) : null;
  // The section being heard (Advertisement, Sponsor, Intro...) shows under the title so a person always knows why the bar is coloured.
  const section = held.appId === "podcasts" ? sectionAt(shownPlan, position) : null;
  const skipRange = activeRange?.kind === "intro" || activeRange?.kind === "recap" || activeRange?.kind === "sponsor" ? activeRange : null;
  const doSkip = (range: SkipRange | null) => { if (!range) return; setSkipped(range); playerEl.currentTime = range.endSec; };
  const undoSkip = () => { if (skipped) { playerEl.dispatchEvent(new Event("podcast-skip-undo")); setSkipped(null); } };
  const pictureInPicture = typeof document !== "undefined" && "pictureInPictureEnabled" in document && document.pictureInPictureEnabled && playerEl instanceof HTMLVideoElement;
  // News Listen (NEWS-04) holds a story being read aloud: expanding opens the story, and its place is not a media position to save.
  const listenStory = storyIdOfListen(held.appId, held.id);
  const listening = listenStory !== null;
  // RADIO-03: a station has no length and no saved place; its page is the station page, and the bar shows the kit's Live badge with no seek.
  const live = liveStationIdOf(held.src) !== null;
  const openPlayPage = () => navigate(listening ? `/apps/news/story?id=${encodeURIComponent(listenStory!)}` : `/apps/${held.appId}/${live ? "station" : playPageOf(held.appId)}?id=${encodeURIComponent(held.id)}`, listening ? undefined : { state: { pageState: { id: held.id } } });

  return (
    <div data-slot="global-mini-player" data-testid="global-mini-player" className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-2 pb-2 md:start-14 md:ps-4 md:pe-4 md:pb-4 print:hidden">
      <div className="pointer-events-auto surface-float relative overflow-hidden">
        <Player
          key={held.id}
          media={playerEl}
          src={held.src}
          kind={held.kind}
          layout="mini"
          onClose={dock.clear}
          placement="dock"
          title={held.title}
          subtitle={section ? section.label : held.subtitle}
          poster={held.poster}
          voiceover={held.appId === "audio" ? dock.voiceover : undefined}
          live={live}
          mediaSession={false}
          onExpand={openPlayPage}
          {...(held.appId === "audio" && !live ? { swipeToSkip: true, onNext: () => { void dock.next(); }, ...(dock.previous ? { onPrevious: () => { void dock.previous?.(); } } : {}) } : {})}
          onProgress={listening || live ? undefined : (p) => {
            api.mediaProgress(held.appId, { media_id: held.id, position_s: p.position_s, duration_s: p.duration_s, reason: p.reason }, p.reason === "unload").catch(() => {});
          }}
          actionsSlot={
            <>
              {held.appId === "podcasts" ? <><SkippedPill range={skipped} onUndo={undoSkip} /><SkipButton range={skipRange} onSkip={() => doSkip(skipRange)} onHear={() => { if (skipRange) playerEl.currentTime = skipRange.startSec; }} /><SkipPrepStatus watch={skip.watch} onRetry={() => void skip.retry()} />
                <AdMark plan={skip.plan} watch={skip.watch} episodeId={held.id} />
                {adSaved > 0 ? <span data-testid="mini-ad-saved" className="whitespace-nowrap pe-2 text-body tabular-nums text-muted-foreground">{i18n._({ id: "Saved {time}", message: "Saved {time}", values: { time: clock(adSaved) } })}</span> : null}
                {skip.plan?.ad?.can_play_clean ? <Button variant={adsThisPlay ? "secondary" : "ghost"} size="sm" aria-pressed={adsThisPlay} data-testid="mini-skip-ads-once" onClick={() => setAdsThisPlay(!adsThisPlay)}>{i18n._({ id: "Skip ads this time", message: "Skip ads this time" })}</Button> : null}</> : null}
              {waiting.loading ? (
                <span role="status" data-testid="mini-loading" className="flex items-center gap-2 pe-2 text-base text-muted-foreground">
                  <Spinner aria-hidden="true" role="presentation" />
                  {waiting.phase === "buffering" ? i18n._({ id: "Buffering", message: "Buffering" }) : i18n._({ id: "Connecting", message: "Connecting" })}
                </span>
              ) : null}
              {waiting.failed ? (
                <span role="alert" data-testid="mini-start-failed" className="flex items-center gap-2 pe-2 text-base text-destructive">
                  {i18n._({ id: "This station did not start. Check your connection, then press Retry.", message: "This station did not start. Check your connection, then press Retry." })}<Button variant="secondary" size="sm" onClick={() => dock.retry?.()}>{i18n._({ id: "Retry", message: "Retry" })}</Button>
                </span>
              ) : null}
              {!live && duration > 0 && Number.isFinite(duration) ? (
                <span className="flex items-center gap-2 pe-2 text-base tabular-nums text-muted-foreground" data-testid="mini-time">
                  <span>{clock(position)}</span>
                  <div className="relative w-28 lg:w-40">
                    <Slider aria-label={i18n._({ id: "Seek", message: "Seek" })} min={0} max={duration} step={1} value={[Math.min(position, duration)]} onValueChange={(value) => { const next = Array.isArray(value) ? value[0] : value; if (typeof next === "number") playerEl.currentTime = next; }} />
                    {held.appId === "podcasts" ? <SkipTrack plan={shownPlan} duration={duration} /> : null}
                  </div>
                  <span>{clock(duration)}</span>
                </span>
              ) : null}
              {isAudio ? <VisualizerMenu /> : null}
              {isAudio ? <SleepMenu /> : null}
              {isAudio ? <Button variant="ghost" size="icon" aria-label={i18n._({ id: "Full screen visualizer", message: "Full screen visualizer" })} onClick={() => setStage(true)}><FullIcon aria-hidden="true" /></Button> : null}
              {pictureInPicture ? <Button variant="ghost" size="icon" aria-label={i18n._({ id: "Picture in picture", message: "Picture in picture" })} onClick={() => void withVideoShown(playerEl, () => (playerEl as HTMLVideoElement).requestPictureInPicture(), "leavepictureinpicture")}><PipIcon aria-hidden="true" /></Button> : null}
              {held.kind === "video" ? <Button variant="ghost" size="icon" aria-label={i18n._({ id: "Full screen", message: "Full screen" })} onClick={() => void withVideoShown(playerEl, () => playerEl.requestFullscreen(), "fullscreenchange")}><FullIcon aria-hidden="true" /></Button> : null}
            </>
          }
        />
        {isAudio && vizOn ? <AudioVisualizer variant={variant} mode="strip" getAnalyser={getAnalyser} palette={palette} active={playing} opacity={0.4} fade className="pointer-events-none absolute inset-0 z-40 size-full grayscale" /> : null}
      </div>
      {stage ? <NowPlayingStage media={held} onClose={closeStage} /> : null}
    </div>
  );
}
