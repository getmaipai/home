// CHAT-07: failed lists refill themselves when Home is back, with no tap on "Try again".
// Back means two signals: the browser says it is online again ("online" event), or the shared
// health read starts succeeding (a fresh value lands on the ["health"] query). Either signal
// refetches every query currently sitting in error state; queries that are not in error are left alone.
import type { QueryClient } from "@tanstack/react-query";

const HEALTH_KEY = ["health"];

export function wireRetryWhenBack(client: QueryClient): void {
  if (typeof window === "undefined") return;

  const refetchErrored = (): void => {
    void client.refetchQueries({
      predicate: (query) => query.state.status === "error",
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