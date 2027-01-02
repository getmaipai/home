import { QueryClient } from "@tanstack/react-query";
import { SHARED_STALE_MS } from "@/lib/sharedReads";
import { wireRetryWhenBack } from "@/lib/retryWhenBack";
import { onWrite } from "@/lib/writeSignal";

/** UI-SPEED-01: how long an answer from Home is reused before a screen asks again (ms). Live reads set their own shorter window below or poll. */
export const DEFAULT_STALE_MS = 30_000;

/** One factory, not a bare `new QueryClient()` at every call site
 * (docs/plans/session-b-ui.md step 3): the hub is a local machine on the
 * household's own network, not a flaky public API, so TanStack Query's
 * default of three silent retries with exponential backoff before a
 * query ever reports `isError` just delays the retry UI `AsyncState`
 * already provides - a failure shows up once, immediately, with a real
 * "Try again" button, not several seconds of a silent spinner. Every
 * QueryClient in the app (the real one in App.tsx, a fresh one per test)
 * is built from this one function. */
export function createQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        // UI-SPEED-01 (audit 2027-01-02): with no window every read was old at once, so each screen asked Home for everything again on
        // every mount and every time the window came forward (62 calls on a Home reload, 77 to open a chat). An answer is now reused for
        // 30 s; a change the person makes still shows at once (see `onWrite` below), and anything live polls or sets its own window.
        staleTime: DEFAULT_STALE_MS,
        refetchOnWindowFocus: false,
      },
    },
  });
  // AUDIT-UI-01 (request storm): one Home load asked for the same person settings about nine times, and for health, install, jobs, plugins,
  // tour progress and companions two or three times each, because every hook mounted at a different moment and each mount refetched.
  // Each endpoint now has one key (`lib/sharedReads.ts`) and a short freshness window, so a read this recent is reused. A write still
  // refreshes at once: `invalidateQueries` ignores freshness.
  client.setQueryDefaults(["settings-values"], { staleTime: SHARED_STALE_MS.settings });
  client.setQueryDefaults(["health"], { staleTime: SHARED_STALE_MS.health });
  client.setQueryDefaults(["install-status"], { staleTime: SHARED_STALE_MS.install });
  client.setQueryDefaults(["jobs"], { staleTime: SHARED_STALE_MS.jobs });
  client.setQueryDefaults(["plugins"], { staleTime: SHARED_STALE_MS.plugins });
  client.setQueryDefaults(["tours-progress"], { staleTime: SHARED_STALE_MS.tours });
  client.setQueryDefaults(["companions"], { staleTime: SHARED_STALE_MS.companions });
  // NEWS-FAST-01: a News page the person has just seen (a front page, a category, a story) is drawn from memory on the way back and
  // refreshed behind it, so moving around the app never waits on the hub or shows a skeleton for what was on screen a moment ago.
  // A save or a follow still refreshes every page at once (the kit's action dispatch invalidates `schema-binding`).
  client.setQueryDefaults(["schema-binding", "package", "news"], { staleTime: 60_000, gcTime: 30 * 60_000 });
  // A story the hub could only summarise yet (its full text is still being fetched) is asked for again until the text lands, then kept.
  const summaryOnly = (data: unknown): boolean => (data as { blocks?: Array<{ props?: { content_source?: string } }> } | undefined)?.blocks?.[0]?.props?.content_source === "teaser";
  client.setQueryDefaults(["schema-binding", "package", "news", "story"], {
    staleTime: (query: { state: { data: unknown } }) => (summaryOnly(query.state.data) ? 0 : 60_000),
    refetchInterval: (query: { state: { data: unknown; dataUpdateCount: number } }) => (summaryOnly(query.state.data) && query.state.dataUpdateCount < 8 ? 1_500 : false),
  });
  // UI-SPEED-01: the person changed something (any successful write). What is held is now old: screens on show keep what they have (as
  // before), the write's own screen refreshes through its own `invalidateQueries`, and the next screen to open asks Home again.
  onWrite(() => { void client.invalidateQueries({ refetchType: "none" }); });
  // CHAT-07: failed lists refill themselves when Home is back (browser online again, or the health read succeeding).
  wireRetryWhenBack(client);
  return client;
}
