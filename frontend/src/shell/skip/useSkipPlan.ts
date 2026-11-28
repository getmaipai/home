import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { skipWatchBusy, type SkipPlan, type SkipWatch } from "./skipPlan";

const WATCH_POLL_MS = 5000;

/** The episode's skip plan, and where the Stack's preparation of it stands. The plan is read once per episode (and on request): it applies to the
 * saved copy's bytes, so a copy that arrives while a live stream is playing must not start skipping that stream. Only `watch` keeps updating. */
export function useSkipPlan(episodeId: string | null | undefined) {
  const [plan, setPlan] = useState<SkipPlan | null>(null);
  const [watch, setWatch] = useState<SkipWatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    if (!episodeId) { setPlan(null); setWatch(null); setError(null); return; }
    setPlan(null);
    try { const next = await api.requestSkipPlan(episodeId); setPlan(next); setWatch(next.watch ?? null); setError(null); }
    catch { setPlan(null); setError("Skip plan unavailable. Playback will continue without skipping; check your connection and retry."); }
  }, [episodeId]);
  useEffect(() => { void refresh(); const listener = () => void refresh(); window.addEventListener("podcast-skip-plan-updated", listener); return () => window.removeEventListener("podcast-skip-plan-updated", listener); }, [refresh]);
  const busy = skipWatchBusy(watch);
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
