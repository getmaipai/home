// CHAT-07: failed lists refill themselves when Home is back, with no tap on "Try again".
// Back means two signals: the browser says it is online again ("online" event), or the shared
// health read lands a fresh success (the ["health"] query). Either signal refetches, once per
// 2 second window, every query sitting in error because Home was unreachable; queries that are
// healthy, or that failed with an answer from Home, are left alone (no refetch storm).
import type { QueryClient } from "@tanstack/react-query";
import { isHubUnreachable } from "@/lib/hubReachability";

const HEALTH_KEY = ["health"];
const WINDOW_MS = 2_000;

export function wireRetryWhenBack(client: QueryClient): void {
  if (typeof window === "undefined") return;

  let lastRound = Number.NEGATIVE_INFINITY;
  const refetchErrored = (): void => {
    const now = Date.now();
    if (now - lastRound < WINDOW_MS) return;
    lastRound = now;
    void client.refetchQueries({
      predicate: (query) => query.state.status === "error" && isHubUnreachable(query.state.error),
    });
  };

  window.addEventListener("online", refetchErrored);

  client.getQueryCache().subscribe((event) => {
    if (event?.type !== "updated") return;
    if (event.action?.type !== "success") return;
    const key = event.query.queryKey;
    if (key.length !== HEALTH_KEY.length || !HEALTH_KEY.every((part, i) => part === key[i])) return;
    refetchErrored();
  });
}
