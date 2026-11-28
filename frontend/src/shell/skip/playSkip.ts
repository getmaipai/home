// AD-STATS-01: what is true for one play only. "Play without ads" and the mini player's "Skip ads this time" turn ad skipping on for the episode being
// played now; nothing is written to settings, and the choice ends when the player closes or another episode starts. The same small store holds the
// ad time a player has skipped in an episode (the server's running total, so a replay or an Undo is already counted right) and the episodes whose
// analysis a person asked for ("Analyse and skip ads"), which start playing without ads once their plan is ready.
import { useCallback, useSyncExternalStore } from "react";
import type { SkipPlan, SkipRange } from "./skipPlan";

/** The id prefixes a `play` action can carry (the schema's play action has only a media id, as `shuffle:` and `offline:` do for Music). */
export const PLAY_WITHOUT_ADS = "noads:";
export const ANALYSE_THEN_PLAY = "analyse:";

const AD_KINDS = new Set(["ad", "sponsor", "bumper"]);

/** The plan as it applies for a play with ads skipped: every ad, sponsor and bumper range is on Skip. Held and rejected ranges still never jump (`applySkip`). */
export function withAdsSkipped(plan: SkipPlan | null | undefined): SkipPlan | null | undefined {
  if (!plan || plan.state !== "ready") return plan;
  return { ...plan, ranges: plan.ranges.map((range: SkipRange) => (AD_KINDS.has(range.kind) ? { ...range, mode: "skip" as const } : range)) };
}

type Listener = () => void;
function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<Listener>();
  return {
    get: () => value,
    set(next: T) { if (Object.is(next, value)) return; value = next; listeners.forEach((listener) => listener()); },
    subscribe(listener: Listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

const adsOnce = createStore<string | null>(null);
const savedByEpisode = createStore<Readonly<Record<string, number>>>({});
const waitingToPlay = createStore<readonly string[]>([]);

/** The one episode whose ads are skipped for this play, or null. */
export const skipAdsThisPlay = {
  get: () => adsOnce.get(),
  set: (id: string | null) => adsOnce.set(id),
  /** The player now holds `heldId` (or nothing): a choice made for another episode ends. */
  follow(heldId: string | null) { if (adsOnce.get() !== null && adsOnce.get() !== heldId) adsOnce.set(null); },
};
export function useSkipAdsThisPlay(episodeId: string | null | undefined): [boolean, (on: boolean) => void] {
  const current = useSyncExternalStore(adsOnce.subscribe, adsOnce.get, adsOnce.get);
  const set = useCallback((on: boolean) => { if (episodeId) adsOnce.set(on ? episodeId : adsOnce.get() === episodeId ? null : adsOnce.get()); }, [episodeId]);
  return [!!episodeId && current === episodeId, set];
}

/** The ad time skipped in an episode, as the server last counted it. */
export const adSaved = {
  set: (id: string, seconds: number) => savedByEpisode.set({ ...savedByEpisode.get(), [id]: seconds }),
  get: (id: string): number | undefined => savedByEpisode.get()[id],
};
export function useAdSaved(episodeId: string | null | undefined, initial: number | undefined): number {
  const all = useSyncExternalStore(savedByEpisode.subscribe, savedByEpisode.get, savedByEpisode.get);
  return (episodeId ? all[episodeId] : undefined) ?? initial ?? 0;
}

/** Episodes whose analysis was asked for and that start playing, ads skipped, when ready. */
export const analyseThenPlay = {
  list: () => waitingToPlay.get(),
  add: (id: string) => { if (!waitingToPlay.get().includes(id)) waitingToPlay.set([...waitingToPlay.get(), id]); },
  remove: (id: string) => waitingToPlay.set(waitingToPlay.get().filter((entry) => entry !== id)),
  clear: () => waitingToPlay.set([]),
  subscribe: waitingToPlay.subscribe,
};
export function useAnalyseThenPlay(): readonly string[] {
  return useSyncExternalStore(waitingToPlay.subscribe, waitingToPlay.get, waitingToPlay.get);
}

/** True for an id a `play` action built with one of the prefixes; `episodeId` is the real media id. */
export function parsePlayId(mediaId: string): { episodeId: string; withoutAds: boolean; analyse: boolean } {
  if (mediaId.startsWith(PLAY_WITHOUT_ADS)) return { episodeId: mediaId.slice(PLAY_WITHOUT_ADS.length), withoutAds: true, analyse: false };
  if (mediaId.startsWith(ANALYSE_THEN_PLAY)) return { episodeId: mediaId.slice(ANALYSE_THEN_PLAY.length), withoutAds: false, analyse: true };
  return { episodeId: mediaId, withoutAds: false, analyse: false };
}
