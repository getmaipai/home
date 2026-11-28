import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { skipWatchBusy, type SkipPlan, type SkipWatch } from "./skipPlan";

const WATCH_POLL_MS = 5000;

/** The episode's skip plan, and where the Stack's preparation of it stands. The plan is read once per episode (and on request): it applies to the
 * saved copy's bytes, so a copy that arrives while a live stream is playing must not start skipping that stream. Only `watch` keeps updating. */
export function useSkipPlan(episodeId: string | null | undefined, options: { followReady?: boolean } = {}) {
  const [plan, setPlan] = useState<SkipPlan | null>(null);
  const [watch, setWatch] = useState<SkipWatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** `soft` keeps what is shown while the new answer comes (a page that only displays the plan; a player never reads it that way). */
  const refresh = useCallback(async (soft = false) => {
    if (!episodeId) { setPlan(null); setWatch(null); setError(null); return; }
    if (!soft) setPlan(null);
    try { const next = await api.requestSkipPlan(episodeId); setPlan(next); setWatch(next.watch ?? null); setError(null); }
    catch { setPlan(null); setError("Skip plan unavailable. Playback will continue without skipping; check your connection and retry."); }
  }, [episodeId]);
  useEffect(() => { void refresh(); const listener = () => void refresh(); window.addEventListener("podcast-skip-plan-updated", listener); return () => window.removeEventListener("podcast-skip-plan-updated", listener); }, [refresh]);
  const busy = skipWatchBusy(watch);
  // AD-STATS-01: a page that only shows the plan (the episode page's ad line and buttons, never a player) reads it again once the Stack finished,
  // so "Play without ads" appears by itself. Players keep the plan they started with.
  const wasBusy = useRef(false);
  const followReady = options.followReady === true;
  useEffect(() => { if (followReady && wasBusy.current && !busy) void refresh(true); wasBusy.current = busy; }, [busy, followReady, refresh]);
  useEffect(() => {
    if (!episodeId || !busy) return;
    const timer = setInterval(() => { api.requestSkipPlan(episodeId).then((next) => setWatch(next.watch ?? null)).catch(() => undefined); }, WATCH_POLL_MS);
    return () => clearInterval(timer);
  }, [episodeId, busy]);
  const retry = useCallback(async () => {
    if (!episodeId) return;
    try { await api.retryPodcastSkip(episodeId); const next = await api.requestSkipPlan(episodeId); setWatch(next.watch ?? null); } catch { /* the line stays as it was; Try again is still there */ }
  }, [episodeId]);
  return { plan, watch, error, refresh, retry };
}
