// MEDIA-VIDEOS-01: which media app plays which kind of item, and where its play page is. The backend's twin is
// backend/src/lib/media/appHost.ts (MEDIA_APPS: the data ids each app serves); this is the shell's half (a link or a `play` action
// becomes a route). Video is built; the other four apps use the same table when their packages land.
export interface MediaAppTarget {
  app: string;
  /** The app's page that plays one item, named in its manifest. */
  page: string;
}

export const MEDIA_APP_FOR_KIND: Readonly<Record<string, MediaAppTarget>> = {
  video: { app: "video", page: "watch" },
  episode: { app: "shows", page: "watch" },
  film: { app: "shows", page: "watch" },
  track: { app: "audio", page: "play" },
  station: { app: "audio", page: "station" },
  podcast_episode: { app: "podcasts", page: "play" },
  book: { app: "books", page: "read" },
  audiobook: { app: "books", page: "listen" },
  chapter: { app: "books", page: "listen" },
};

export const MEDIA_APP_IDS: readonly string[] = [...new Set(Object.values(MEDIA_APP_FOR_KIND).map((target) => target.app))];

export const isMediaApp = (id: string): boolean => MEDIA_APP_IDS.includes(id);

/** The apps whose toolbar uses the media family's header (large title, icon controls on the end side, sections as pill tabs): the media
 * apps, News and Weather. This selects the header only; playback behavior still asks `isMediaApp`. */
export const usesFamilyHeader = (id: string): boolean => isMediaApp(id) || id === "news" || id === "weather";

/** The route that plays `id`, for an item of this kind; null for a kind no app plays. The id also rides in the query so a reload or a
 * shared link opens the same item (PackageAppPage reads it into the page's state). */
export function playRoute(kind: string, id: string): string | null {
  const target = MEDIA_APP_FOR_KIND[kind];
  return target ? `/apps/${target.app}/${target.page}?id=${encodeURIComponent(id)}` : null;
}

/** Whether pressing Play on `mediaId` would only reopen what is already open: the host holds this item and the person is on its play page.
 * Then Play resumes (if paused) and never navigates again, so a second click cannot stack history entries or restart a station that is still connecting. */
export function playIsAlreadyOpen(heldId: string | null, pathname: string, to: string, mediaId: string): boolean {
  return heldId !== null && heldId === mediaId && to.split("?")[0] === pathname;
}

/** The media app whose area this path is in (`/apps/video/watch` is `video`), or null. */
export function mediaAppOfPath(pathname: string): string | null {
  const match = /^\/apps\/([a-z][a-z0-9-]*)(?:\/|$)/.exec(pathname);
  return match && isMediaApp(match[1]!) ? match[1]! : null;
}

/** MEDIA-POLISH-01: the page of `app` that plays one item (`watch` for Video), or null for an app that is not a media app. */
export function playPageOf(app: string): string | null {
  if (app === "books") return "listen";
  return Object.values(MEDIA_APP_FOR_KIND).find((target) => target.app === app)?.page ?? null;
}

export function isMediaPlayPage(app: string, page: string): boolean {
  // Radio's station page hosts playback in the shell's global mini player, not in the page itself.
  if (app === "audio" && page === "station") return false;
  return page === playPageOf(app) || (app === "books" && page === "read") || Object.values(MEDIA_APP_FOR_KIND).some((target) => target.app === app && target.page === page);
}

/** The first tab of an app's own toolbar: a media app names it for what it does, News calls it Today (its index page is the day's
 * stories), and any other package app keeps the generic "Overview". */
export function appHomeLabel(app: string, media: boolean): string {
  if (media) return homeLabelOf(app);
  return app === "news" ? "Today" : "Overview";
}

/** The first tab of a media app: "Home" for Video, Shows, Podcasts and Audio (the word the sidebar's first row uses), "Reading" for Books. */
export function homeLabelOf(app: string): string {
  if (app === "books") return "Reading";
  return "Home";
}

/** U1: the chip row of an app with header modes follows the sidebar of the current mode: its page entries, without the index (the Home
 * chip is drawn separately) and search. `groups` are the groups of the current mode (`sidebarInMode`). An app with no modes, or a sidebar
 * with no page entries, keeps its own `sections`. */
export function chipSections<S extends { page: string; label: string }>(sections: S[], groups: ReadonlyArray<{ pages?: ReadonlyArray<{ page: string; label: string }> }> | undefined, hasModes: boolean): S[] | Array<{ page: string; label: string }> {
  const entries = groups?.flatMap((group) => group.pages ?? []) ?? [];
  if (!hasModes || entries.length === 0) return sections;
  return entries.filter((entry) => entry.page !== "index" && entry.page !== "search").map((entry) => ({ page: entry.page, label: entry.label }));
}
