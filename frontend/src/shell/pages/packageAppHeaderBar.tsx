import { useMemo, useState, useSyncExternalStore, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@maipai/ui/src/dashboard/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@maipai/ui/src/dashboard/components/ui/tabs";
import HeaderSearch, { type SearchGroup } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderSearch";
import type { AppRow, ResolvedSetting } from "@/lib/api";
import { api, type Roster } from "@/lib/api";
import type { AvailableTour } from "@/shell/useTourRunner";
import { APP_SEARCH_DATA, appSearchGroups, type AppSearchRow } from "./appSearchResults";
import { categoryHref, episodeHref, fetchPodcastSearch, showHref } from "./podcastSearchData";
import { navigateOf } from "@/shell/useAppSidebar";
import { PageHeaderTitle } from "@/shell/pageHeaderTitle";
import { getIcon } from "@maipai/ui/src/icons";
import { i18n } from "@lingui/core";
import { navigateBack } from "@/shell/media/navigateBack";
import { iconNames } from "@maipai/ui/src/icons";

// Package app pages publish their title and header action data here for the stable components
// registered with useHeaderExtra. The shell header renders them beside the companion avatar.
export interface PackageAppHeaderState {
  to: string;
  label: string;
  title?: string;
  settingsArea?: string;
  /** MEDIA-HEADER-01: the app's own header buttons, the mode in force and where a search goes. */
  header?: AppRow["header"];
  mode?: string;
  onMode?: (id: string) => void;
  searchTo?: string;
  searchQuery?: string;
  detail?: boolean;
  /** A detail page on a phone: the app address its Back button returns to (drawn in the header row, before the title). */
  back?: string;
  /** A phone app with a search page: the Search button sits in the header, beside the companion. */
  phoneSearchTo?: string;
  availableTours?: AvailableTour[];
  replayTour?: (packageId: string, tourId: string) => boolean;
}

let current: PackageAppHeaderState | null = null;
const listeners = new Set<() => void>();

export function publishPackageAppHeader(next: PackageAppHeaderState | null): void {
  const same = current === next || (current !== null && next !== null && current.to === next.to && current.label === next.label && current.title === next.title && current.settingsArea === next.settingsArea && current.header === next.header && current.mode === next.mode && current.onMode === next.onMode && current.searchTo === next.searchTo && current.searchQuery === next.searchQuery && current.detail === next.detail && current.back === next.back && current.phoneSearchTo === next.phoneSearchTo && current.availableTours === next.availableTours && current.replayTour === next.replayTour);
  if (same) return;
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function snapshot(): PackageAppHeaderState | null {
  return current;
}

const createTourKey = (page: string) => `tour.prompt.dismissed.${page}`;
const dismissedThisSession = new Set<string>();

export function PackageHeaderTourPrompt({ state, person, pathname, availableTours, replay }: {
  state: PackageAppHeaderState | null;
  person: Roster | null;
  pathname: string;
  availableTours: AvailableTour[];
  replay: (packageId: string, tourId: string) => boolean;
}) {
  const queryClient = useQueryClient();
  const page = pathname.split("/").filter(Boolean).at(-1) ?? "";
  const pageKey = state?.to === "/apps/video" && page === "create" ? "video.create" : "";
  const scope = person ? `person:${person.id}` : "";
  const values = useQuery({ queryKey: ["settings-values", scope], queryFn: () => api.settingsValues(scope), enabled: Boolean(pageKey && scope) });
  const identity = person && pageKey ? `${person.id}:${pageKey}` : "";
  const [hidden, setHidden] = useState(() => dismissedThisSession.has(identity));
  useEffect(() => { setHidden(dismissedThisSession.has(identity)); }, [identity]);
  const key = pageKey ? createTourKey(pageKey) : "";
  const dismissed = values.data?.find((row) => row.key === key)?.value === true;
  const tour = availableTours.find(({ packageId: id, tour: manifestTour }) => id === "video" && manifestTour.id === "tour.video.create");
  if (!pageKey || !person || !tour || dismissed || hidden || values.isPending) return null;
  const dismiss = async () => {
    dismissedThisSession.add(identity);
    setHidden(true);
    try {
      const saved = await api.setSetting(scope, key, true);
      queryClient.setQueryData<ResolvedSetting[]>(["settings-values", scope], (old) => [...(old ?? []).filter((row) => row.key !== key), saved]);
    } catch { dismissedThisSession.delete(identity); setHidden(false); }
  };
  return <section aria-label={i18n._({ id: "Take a quick tour", message: "Take a quick tour" })} className="mx-4 my-2 flex max-w-lg flex-wrap items-center gap-2 rounded-md border border-border bg-card p-3 text-card-foreground">
    <p className="me-auto text-body font-medium">{i18n._({ id: "Take a quick tour", message: "Take a quick tour" })}</p>
    <Button type="button" size="sm" onClick={() => { void dismiss(); replay(tour.packageId, tour.tour.id); }}>{i18n._({ id: "Start", message: "Start" })}</Button>
    <Button type="button" variant="ghost" size="sm" onClick={() => { void dismiss(); }}>{i18n._({ id: "Not now", message: "Not now" })}</Button>
  </section>;
}

export function packageHeaderTourData(state: PackageAppHeaderState | null, pathname: string, runner: { availableTours: AvailableTour[]; replay: (packageId: string, tourId: string) => boolean }) {
  const enabled = state?.to === "/apps/video" && pathname.split("/").filter(Boolean).at(-1) === "create";
  return enabled ? { availableTours: runner.availableTours, replayTour: runner.replay } : {};
}


const GearIcon = getIcon("settings");
const ArrowLeftIcon = getIcon("arrow-left");
const MoreIcon = getIcon("more-horizontal");
const SearchIcon = getIcon("search");

/** The app's own search: the palette lists the app's matching songs in place, with a last row to the app's full search page. */
export function packageSearchQuery(urlSearch: string, pageState: Record<string, unknown>): string {
  const urlQuery = new URLSearchParams(urlSearch).get("q");
  return urlQuery ?? (typeof pageState.q === "string" ? pageState.q : "");
}
export function packageSearchScope(label: string, query: string) {
  return { label, query };
}

function AppSearch({ label, appTo, query }: { label: string; appTo: string; query?: string }) {
  const remote = useMemo(() => {
    const pkg = appTo.split("/")[2] ?? "";
    const spec = APP_SEARCH_DATA[pkg];
    return async (query: string): Promise<SearchGroup[]> => {
      const q = query.trim();
      if (q.length < 2) return [];
      if (pkg === "podcasts") {
        // SEARCH-SAME-01: exactly what the Search page shows, in the same order (episodes of shows you follow, then shows, then categories).
        const found = await fetchPodcastSearch(q);
        const groups: SearchGroup[] = [];
        if (found.episodes.length) groups.push({ kind: "app", heading: "Episodes", results: found.episodes.map((row) => ({ kind: "track", id: row.id, title: row.title, ...(row.author ? { subtitle: row.author } : {}), ...(row.summary ? { meta: row.summary } : {}), ...(row.thumbnail ? { thumbnail: row.thumbnail } : {}), href: episodeHref(row) })) });
        if (found.shows.length) groups.push({ kind: "app", heading: "Shows", results: found.shows.map((row) => ({ kind: "app", id: row.id, title: row.title, ...(row.author || row.channel ? { subtitle: row.author || row.channel } : {}), ...(row.thumbnail ? { thumbnail: row.thumbnail } : {}), href: showHref(row), ...(row.feed_url ? { action: row.action_label ?? "Follow" } : {}) })) });
        if (found.categories.length) groups.push({ kind: "app", heading: "Categories", results: found.categories.map((row) => ({ kind: "app", id: row.id, title: row.title, href: categoryHref(row) })) });
        return [...groups, { kind: "app", heading: label, results: [{ kind: "app", id: "search", title: `Search ${label} for “${q}”`, href: `${appTo}/search?q=${encodeURIComponent(q)}` }] }];
      }
      const rows = spec ? await api.appData<AppSearchRow[]>(pkg, spec.data, { q }).catch(() => []) : [];
      return appSearchGroups({ to: appTo, label }, q, Array.isArray(rows) ? rows : [], spec?.playPage);
    };
  }, [appTo, label]);
  const scope = packageSearchScope(label, query ?? "");
  return <HeaderSearch scope={scope} remote={remote} />;
}

/** The app's search and mode switch, centred on the whole header row (the sticky header is its positioning parent), so it sits over the
 * middle of the right pane whatever the title and the buttons weigh. Below 768 px there is no room to centre it over the title: it sits in the row after the title (MUSIC-POLISH-01), and below 640 px the search icon steps aside because the right group carries its own Search button beside the avatar. Registered in the header's left slot; the right group only holds what sits beside the avatar. */
function PackageAppHeaderCenter() {
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (!state) return null;
  const { header } = state;
  const modes = header?.modes ?? [];
  return (
    <div className={`flex shrink-0 items-center gap-2 max-md:-ms-4 md:absolute md:left-1/2 md:top-1/2 md:w-max md:max-w-lg md:-translate-x-1/2 md:-translate-y-1/2 md:justify-center md:gap-3${state.detail ? " max-sm:hidden" : ""}`} data-testid="app-header-center">
      {header?.search && state.searchTo ? <div className="hidden sm:block"><AppSearch label={state.label} appTo={state.to} query={state.searchQuery} /></div> : null}
      {modes.length > 1 && state.mode ? (
        <Tabs className="max-md:hidden" value={state.mode} onValueChange={(value) => state.onMode?.(String(value))}>
          <TabsList variant="ink" aria-label={`${state.label} mode`}>
            {modes.map((mode) => <TabsTrigger key={mode.id} value={mode.id}>{mode.label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
      ) : null}
    </div>
  );
}

/** The header's left slot for a package app: the page title, then the centred search and modes. */
export function PackageAppHeaderLeft() {
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  const navigate = useNavigate();
  const back = state?.back;
  return <>{back ? <Button type="button" variant="ghost" size="icon" className="shrink-0 sm:hidden" data-testid="header-back" aria-label={i18n._({ id: "Back", message: "Back" })} onClick={() => navigateBack(navigate, back)}><ArrowLeftIcon aria-hidden="true" /></Button> : null}<PageHeaderTitle /><PackageAppHeaderCenter /></>;
}

export function PackageAppHeaderActions() {
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  const navigate = useNavigate();
  const tour = state?.availableTours?.[0];
  if (!state) return null;
  const { header } = state;
  const open = (action: unknown) => { const target = navigateOf(action); if (target) navigate(target.to, { state: { pageState: target.state } }); };
  const primary = header?.actions?.primary;
  const more = header?.actions?.more ?? [];
  const searchTo = state.phoneSearchTo;
  return <>
    {tour ? <Button type="button" variant="ghost" onClick={() => state?.replayTour?.(tour.packageId, tour.tour.id)}>{i18n._({ id: "How it works", message: "How it works" })}</Button> : null}
    {searchTo ? <Button type="button" variant="ghost" size="icon-lg" className="sm:hidden" data-testid="header-search" aria-label={i18n._({ id: "Search {name}", message: "Search {name}", values: { name: state.label } })} onClick={() => navigate(searchTo)}><SearchIcon aria-hidden="true" /></Button> : null}
    {primary ? <Button type="button" onClick={() => open(primary.open)}>{primary.label}</Button> : null}
    {more.length > 0 ? (
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-lg" aria-label={`More ${state.label} actions`} />}><MoreIcon aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end">{more.map((item) => <DropdownMenuItem key={item.label} onSelect={() => open(item.open)}>{item.label}</DropdownMenuItem>)}</DropdownMenuContent>
      </DropdownMenu>
    ) : null}
    {state.settingsArea ? <Button type="button" variant="ghost" size="icon-lg" className="max-md:hidden" aria-label={`${state.label} settings`} onClick={() => navigate(`/settings/${state.settingsArea}`)}><GearIcon aria-hidden="true" /></Button> : null}
  </>;
}

// The sections of an app as the kit's phone bar entries (phone-minimal-2026-10-25 P2): the app's own index first (active only on its
// own address), then each section, and, when the app has a search page, where it is (the header's Search button, not a bar item). An icon the hub did not name falls back
// to one of the kit's own.
const SECTION_ICONS: Record<string, string> = { mix: "sparkles", following: "heart", saved: "bookmark", library: "folder", history: "history", "watch-later": "clock", search: "search", channel: "layout-grid", albums: "disc-3", artists: "mic-vocal", songs: "music", playlists: "list-music" };
// An app whose own icon is also a section's icon (Music: the note is Songs) names its index tab differently.
const HOME_ICONS: Record<string, string> = { "/apps/audio": "headphones" };
const iconOrNull = (name: string | null | undefined): string | null => (name && (iconNames as string[]).includes(name) ? name : null);
export interface SectionsBarEntries {
  entries: Array<{ to: string; icon: string; label: string; exact?: boolean }>;
  /** Where the app's search page is; it has no bar item, the header carries a Search button instead. */
  searchTo?: string;
  more: Array<{ to: string; icon: string; label: string }>;
}
export function sectionsBarEntries(app: { to: string; label?: string; icon?: string | null; settings_area?: { id: string } | null; sections: ReadonlyArray<{ page: string; label: string; icon?: string | null }> }, homeLabel: string, hasSearchPage: boolean, modePages: ReadonlyArray<{ page: string }> = []): SectionsBarEntries {
  const sections = app.sections.filter((section) => section.page !== "search");
  const modePageSet = new Set(modePages.filter((mode) => mode.page !== "index").map((mode) => mode.page));
  const orderedSections = modePageSet.size === 0 ? sections : [
    ...sections.filter((section) => modePageSet.has(section.page)),
    ...sections.filter((section) => !modePageSet.has(section.page)),
  ];
  const entries = [
    { to: app.to, icon: HOME_ICONS[app.to] ?? iconOrNull(app.icon) ?? "layout-grid", label: homeLabel, exact: true },
    ...orderedSections.map((section) => ({ to: `${app.to}/${section.page}`, icon: SECTION_ICONS[section.page] ?? iconOrNull(section.icon) ?? "layout-grid", label: section.label })),
  ];
  // The last item is always the three-dot More button: the app's settings live under it, with anything that did not fit.
  const more = app.settings_area?.id ? [{ to: `/settings/${app.settings_area.id}`, icon: "settings", label: `${app.label ?? "App"} settings` }] : [];
  return hasSearchPage ? { entries, searchTo: `${app.to}/search`, more } : { entries, more };
}
