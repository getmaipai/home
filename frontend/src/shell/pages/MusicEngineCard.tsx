// UI-U6: what is wrong with music, and the next step. The props of one kit StatusCard per state of the music engine (not installed, starting,
// not answering). The Create page shows it in place of the old "no engine" alert and polls while the engine is not ready, so the
// card goes away by itself and Create turns on. Kit parts only (rule 9): no className, no wrapper component.
import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { StatusCardProps } from "@maipai/ui/src/elements/status-card";
import { musicApi, type MusicStatus } from "@/lib/musicApi";

export type MusicEngineState = NonNullable<MusicStatus["engine_state"]>;
export const MUSIC_POLL_MS = 2000;
/** After this long in "starting" the line says it is slow. */
export const MUSIC_SLOW_START_MS = 45_000;

/** The engine state. An older hub sends none: `can_make` true is ready, false is not installed. */
export function musicEngineStateOf(status: MusicStatus): MusicEngineState {
  return status.engine_state ?? (status.can_make ? "ready" : "not_installed");
}

/** The music status, read again every 2 seconds while the engine is not ready (the backend caches the Stack read for 20 s, so a poll can see older data). */
export function useMusicStatus() {
  return useQuery({
    queryKey: ["music-status"],
    queryFn: () => musicApi.status(),
    retry: false,
    staleTime: (query) => (query.state.data && musicEngineStateOf(query.state.data) === "ready" ? 10_000 : 0),
    refetchInterval: (query) => (query.state.data && musicEngineStateOf(query.state.data) !== "ready" ? MUSIC_POLL_MS : false),
  });
}

/**
 * The card for a music engine that cannot make a song yet, as the props of one kit StatusCard (null when the engine is ready). The caller renders
 * `<StatusCard {...card} />` itself: a Home component whose root is a kit Element is a wrapper (rule 9, ELEMENTS-LINT-03), so this is a hook and the
 * Element stays at its use site. `now` overrides the milliseconds spent starting (tests).
 */
export function useMusicEngineCard({ status, admin, onRetry, now }: { status: MusicStatus; admin: boolean; onRetry: () => void; now?: number }): StatusCardProps | null {
  const navigate = useNavigate();
  const state = musicEngineStateOf(status);
  const [began, setBegan] = useState<number | null>(null);
  const [, tick] = useState(0);
  // The clock restarts each time the engine begins starting again.
  useEffect(() => {
    if (state !== "starting") { setBegan(null); return; }
    setBegan((current) => current ?? Date.now());
    if (now !== undefined) return;
    const timer = setInterval(() => tick((count) => count + 1), 1000);
    return () => clearInterval(timer);
  }, [state, now]);
  if (state === "ready") return null;
  if (state === "starting") {
    const slow = (now ?? (began === null ? 0 : Date.now() - began)) >= MUSIC_SLOW_START_MS;
    return { kind: "progress", title: i18n._({ id: "Starting the music engine", message: "Starting the music engine" }),
      line: slow ? i18n._({ id: "This is taking longer than usual. Home keeps trying.", message: "This is taking longer than usual. Home keeps trying." }) : i18n._({ id: "The model is on disk and loading. This takes a few seconds.", message: "The model is on disk and loading. This takes a few seconds." }) };
  }
  if (state === "unreachable") {
    return { kind: "problem", title: i18n._({ id: "The music engine is not answering", message: "The music engine is not answering" }), line: i18n._({ id: "Home keeps trying.", message: "Home keeps trying." }),
      action: { label: i18n._({ id: "Try now", message: "Try now" }), onSelect: onRetry } };
  }
  return admin
    ? { kind: "attention", title: i18n._({ id: "Set up music", message: "Set up music" }), line: i18n._({ id: "Pick a model set. Downloads resume if interrupted.", message: "Pick a model set. Downloads resume if interrupted." }),
      action: { label: i18n._({ id: "Choose a model", message: "Choose a model" }), onSelect: () => navigate("/settings/stack?tab=models") } }
    : { kind: "attention", title: i18n._({ id: "Ask an admin to add a music model", message: "Ask an admin to add a music model" }) };
}
