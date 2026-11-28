// MEDIA-VIDEOS-01: hands a media app's playing element to the shell's audio session (AUDIO-SESSION-01), so one thing plays at a time
// across media and chat voice, the person's video speed applies, the sleep timer reaches it and the Media Session shows its title.
// MEDIA-POLISH-01: the element is the media host's own (mediaHost.tsx), registered for as long as the host holds the item, on the
// watch page, in the docked mini bar and while the person is in another app. It draws nothing.
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAudioRegistration } from "@/shell/audioSessionContext";
import type { AudioChapter, AudioItem, AudioKind } from "@/shell/audioSession";
import { useSkipPlan } from "@/shell/skip/useSkipPlan";
import { applySkip, formatTimeSaved, mergeSkipToast, type SkipRange, type SkipToastBatch } from "@/shell/skip/skipPlan";
import { adSaved, useSkipAdsThisPlay, withAdsSkipped } from "@/shell/skip/playSkip";
import { i18n } from "@lingui/core";
import { useToast } from "@maipai/ui/src/primitives/Toast";

interface PlayedItem {
  id: string;
  title: string;
  channel: string | null;
  poster: string | null;
  duration_s: number | null;
  kind?: string;
  show_id?: string;
  show_rate?: number;
  chapters: Array<{ start_s: number; title: string }>;
}

/** The item's chapters with an end each (the next one's start, the last one's the length), for the sleep timer's "end of chapter". */
export function chaptersWithEnds(chapters: PlayedItem["chapters"], durationS: number | null): AudioChapter[] {
  const sorted = [...chapters].sort((a, b) => a.start_s - b.start_s);
  return sorted.map((chapter, index) => ({ start_s: chapter.start_s, end_s: sorted[index + 1]?.start_s ?? durationS ?? chapter.start_s, title: chapter.title }));
}

/** The audio session's kind for what an app plays: it decides the person's speed (`audio.speed.<kind>`) and the sleep timer's reach. */
export function audioKindOfApp(appId: string): AudioKind {
  if (appId === "podcasts") return "podcast";
  if (appId === "audio") return "music";
  if (appId === "books") return "audiobook";
  if (appId === "news") return "spoken_reply";
  return "video";
}

/** ADULT-LOCK-05: an adult-only item never registers with the audio session (no Media Session title, no speed, no sleep timer reach) and nothing is looked up
 * for it. The host never holds one (createMediaStore refuses it), so this only closes the door for a caller that reaches here some other way. */
export function MediaPlayerRegistration({ adultOnly = false, ...props }: RegistrationProps) {
  return adultOnly ? null : <RegisteredPlayer {...props} />;
}

interface RegistrationProps { appId: string; mediaId: string | null; element: HTMLMediaElement | null; next?: (() => void) | undefined; liveSubtitle?: string; adultOnly?: boolean }

function RegisteredPlayer({ appId, mediaId, element, next, liveSubtitle }: Omit<RegistrationProps, "adultOnly">) {
  const skip = useSkipPlan(appId === "podcasts" ? mediaId : null);
  const refreshSkip = skip.refresh;
  // AD-STATS-01: "Play without ads" and "Skip ads this time" turn ad skipping on for this play only; nothing in settings changes.
  const [adsThisPlay] = useSkipAdsThisPlay(appId === "podcasts" ? mediaId : null);
  const plan = useMemo(() => (adsThisPlay ? withAdsSkipped(skip.plan) ?? null : skip.plan), [adsThisPlay, skip.plan]);
  // AD-STATS-01: tell the hub which ad breaks this player really skipped (it counts the plan's own length), and which ones Undo gave back.
  const reportSkip = useCallback((body: { start_sec: number; end_sec?: number; undone?: boolean }) => {
    if (!mediaId) return;
    void api.reportPodcastAdSkip(mediaId, body).then((answer) => adSaved.set(mediaId, answer.skipped_seconds)).catch(() => undefined);
  }, [mediaId]);
  const { push } = useToast();
  const pushRef = useRef(push); pushRef.current = push;
  const lastSkip = useRef<SkipRange | null>(null);
  const batch = useRef<SkipToastBatch | null>(null);
  const replayEnd = useRef<number | null>(null);
  const batchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undo = useCallback(() => {
    if (!element || !lastSkip.current || !batch.current) return;
    reportSkip({ start_sec: batch.current.undoRange.startSec, end_sec: batch.current.replayEnd, undone: true });
    element.currentTime = batch.current.undoRange.startSec;
    replayEnd.current = batch.current.replayEnd;
    lastSkip.current = null; batch.current = null;
    element.play().catch(() => {});
    element.dispatchEvent(new Event("podcast-skip-undone"));
  }, [element, reportSkip]);
  useEffect(() => {
    if (!element) return;
    const onUndo = () => undo();
    element.addEventListener("podcast-skip-undo", onUndo);
    return () => element.removeEventListener("podcast-skip-undo", onUndo);
  }, [element, undo]);
  useEffect(() => {
    if (!element || appId !== "podcasts") return;
    const onTime = () => {
      if (replayEnd.current !== null) {
        if (element.currentTime >= replayEnd.current) replayEnd.current = null;
        else return;
      }
      const range = applySkip(plan, element.currentTime);
      if (!range) return;
      lastSkip.current = range;
      reportSkip({ start_sec: range.startSec, end_sec: range.endSec });
      batch.current = mergeSkipToast(batch.current, range, Date.now());
      const currentBatch = batch.current;
      element.dispatchEvent(new CustomEvent("podcast-skip-announced", { detail: { ...range, startSec: currentBatch.undoRange.startSec, endSec: currentBatch.replayEnd, savedSeconds: currentBatch.savedSeconds } }));
      pushRef.current(i18n._({ id: "Skipped a break, {saved}", message: "Skipped a break, {saved}", values: { saved: formatTimeSaved(currentBatch.savedSeconds) } }), { kind: "recovery", action: { label: i18n._({ id: "Undo", message: "Undo" }), onSelect: () => element.dispatchEvent(new Event("podcast-skip-undo")) } });
      if (batchTimer.current) clearTimeout(batchTimer.current);
      batchTimer.current = setTimeout(() => { batch.current = null; lastSkip.current = null; }, 7000);
      element.currentTime = range.endSec;
    };
    element.addEventListener("timeupdate", onTime);
    return () => { element.removeEventListener("timeupdate", onTime); if (batchTimer.current) clearTimeout(batchTimer.current); };
  }, [appId, element, plan, reportSkip]);
  useEffect(() => {
    if (!element || appId !== "podcasts") return;
    const onPlan = () => { void refreshSkip(); };
    element.addEventListener("podcast-skip-undo", onPlan as EventListener);
    return () => element.removeEventListener("podcast-skip-undo", onPlan as EventListener);
  }, [appId, element, refreshSkip]);
  const item = useQuery({
    queryKey: ["media-registration", appId, mediaId],
    queryFn: async () => {
      // A story being read aloud (News Listen) has no media item; the host's title is all the audio session needs.
      if (appId === "news") return { id: mediaId ?? "", title: "Story", channel: null, poster: null, duration_s: null, chapters: [] };
      const found = await api.appData<PlayedItem | PlayedItem[]>(appId, "item", { id: mediaId });
      return Array.isArray(found) ? (found[0] ?? null) : found;
    },
    enabled: mediaId !== null,
    staleTime: 60_000,
  });

  const played = item.data ?? null;
  const audioItem = useMemo<AudioItem>(
    () => ({
      title: played?.title ?? (appId === "podcasts" ? "Episode" : appId === "audio" ? "Song" : "Video"),
      // A live station: the Media Session shows the station as the title and what is on now as the artist line.
      ...(liveSubtitle !== undefined ? (liveSubtitle ? { artist: liveSubtitle } : {}) : played?.channel ? { artist: played.channel } : {}),
      ...(played?.poster ? { artworkUrl: played.poster } : {}),
      ...(played ? { chapters: chaptersWithEnds(played.chapters ?? [], played.duration_s) } : {}),
    }),
    [played, appId, liveSubtitle],
  );
  useAudioRegistration(played ? element : null, { kind: audioKindOfApp(appId), item: audioItem, ...(appId === "podcasts" ? { ownRate: true } : {}), ...(next ? { next } : {}) });
  // PODCAST-RATE-01: a speed picked while the show is docked (no play page mounted to save it) is saved for the show too. The play page saves its own picks; this
  // covers the rest, and a speed equal to the last one saved or applied is not sent again.
  const savedRate = useRef<number | null>(null);
  const showId = appId === "podcasts" ? played?.show_id ?? null : null;
  useEffect(() => { savedRate.current = played?.show_rate ?? null; }, [showId, played?.show_rate]);
  useEffect(() => {
    if (!element || !showId) return;
    const onRate = () => {
      const rate = Math.round(element.playbackRate * 100) / 100;
      if (!Number.isFinite(rate) || rate < 0.5 || rate > 2 || rate === savedRate.current) return;
      savedRate.current = rate;
      void api.patchShowRate(showId, rate).catch(() => { savedRate.current = null; });
    };
    element.addEventListener("ratechange", onRate);
    return () => element.removeEventListener("ratechange", onRate);
  }, [element, showId]);
  useEffect(() => {
    if (appId !== "books" || !element || !mediaId || !played || played.kind !== "chapter") return;
    const report = (reason: string) => { if (Number.isFinite(element.currentTime)) void api.mediaProgress(appId, { media_id: mediaId, position_s: element.currentTime, duration_s: Number.isFinite(element.duration) ? element.duration : played.duration_s ?? 0, reason }, reason === "unload").catch(() => {}); };
    const pause = () => report("pause"); const seek = () => report("seek"); const ended = () => report("ended"); const unload = () => report("unload");
    element.addEventListener("pause", pause); element.addEventListener("seeked", seek); element.addEventListener("ended", ended); window.addEventListener("pagehide", unload);
    const timer = setInterval(() => { if (!element.paused && !element.ended) report("interval"); }, 10_000);
    return () => { unload(); clearInterval(timer); element.removeEventListener("pause", pause); element.removeEventListener("seeked", seek); element.removeEventListener("ended", ended); window.removeEventListener("pagehide", unload); };
  }, [appId, mediaId, element, played]);
  return null;
}
