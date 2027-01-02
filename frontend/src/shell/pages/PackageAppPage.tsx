import { i18n } from "@lingui/core";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { errorLine } from "@/lib/hubReachability";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Tabs, TabsList, TabsTrigger } from "@maipai/ui/src/dashboard/components/ui/tabs";
import { useHeaderExtra } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderExtraContext";
import { useIsPhoneLayout } from "@maipai/ui/src/dashboard/layouts/full/FullLayout";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { SchemaPage } from "@maipai/ui/src/schema/SchemaPage";
import { ErrorBoundary } from "@maipai/ui/src/primitives/ErrorBoundary";
import { ArticleSpeechContext } from "@maipai/ui/src/primitives/ArticleView";
import { ListenStatusContext } from "@/shell/mediaHost";
import { PageNodeSchema } from "@maipai/ui/src/schema/types";
import { cn } from "@maipai/ui/src/utils";
import { ApiError, api, type Roster } from "@/lib/api";
import { NotFoundPage } from "@/shell/pages/NotFoundPage";
import { useAppRows } from "@/shell/useAppCatalog";
import { useTabItem } from "@/shell/tabIdentity";
import { MinimizeButton } from "@/shell/media/MinimizeButton";
import { MusicVisualizerSection } from "@/shell/media/MusicVisualizerSection";
import { appHomeLabel, chipSections, isMediaApp, isMediaPlayPage, usesFamilyHeader } from "@/shell/mediaApps";
import { SectionSidebar } from "@maipai/ui/src/primitives/SectionSidebar";
import { RouteSkeleton } from "@maipai/ui/src/primitives/RouteSkeleton";
import { WeatherForecastPage, dedupeLocations, type WeatherLocation } from "@maipai/ui/src/elements/weather-forecast-page";
import { navigateOf, useAppSidebar } from "@/shell/useAppSidebar";
import { rememberMode, rememberedMode, resolveMode, sidebarInMode } from "@/shell/appHeaderModes";
import { MediaHubFrame } from "@/shell/MediaHubFrame";
import { useMediaHubActive } from "@/shell/mediaHubSession";
import { PackageAppHeaderActions, PackageAppHeaderLeft, PackageHeaderTourPrompt, publishPackageAppHeader, packageHeaderTourData, packageSearchQuery } from "@/shell/pages/packageAppHeaderBar";
import type { useTourRunner } from "@/shell/useTourRunner";
import { MusicStudioPage, isStudioPage } from "@/shell/pages/MusicStudioPages";
import { formatDate, formatTime } from "@/lib/format";
import { navigateBack } from "@/shell/media/navigateBack";
import { getIcon } from "@maipai/ui/src/icons";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import "./packageAppNews.css";
import "./packageAppWeather.css";
import { EpisodeHeaderBar } from "@/shell/pages/EpisodeHeaderBar";
import { EpisodeSkipPrep } from "@/shell/skip/SkipPrepStatus";
import { PodcastShowSkipSettingsAction, PodcastSkipSettingsPage } from "@/shell/pages/PodcastSkipSettingsPage";
import { PodcastTimeSaved } from "@/shell/pages/PodcastTimeSaved";
import { PodcastShowHeader } from "@/shell/pages/PodcastShowHeader";
import { PodcastShowToolbar } from "@/shell/pages/PodcastShowToolbar";
import { PodcastCategoriesPage } from "@/shell/pages/PodcastCategoriesPage";
import { PodcastFiltersPage } from "@/shell/pages/PodcastFiltersPage";
import { PodcastHome, PodcastNew, PodcastSearch } from "@/shell/pages/PodcastBrowse";
import { mediaDemoOf } from "@/shell/composer/composerModes";


function VideoDetails({ id }: { id: string }) {
  const query = useQuery({
    queryKey: ["video-details", id],
    queryFn: () => api.appData<{ rows?: { title?: string; channel?: string; date?: string; published_at?: string; description?: string }[] }>("video", "item", { id }),
    enabled: Boolean(id),
  });
  const item = query.data?.rows?.[0];
  if (!item) return null;
  const date = item.date ?? item.published_at;
  return <section className="flex flex-col gap-3" data-slot="video-details">
    <h2 className="text-xl font-bold tracking-tight text-foreground">{item.title}</h2>
    <p className="text-sm text-muted-foreground">{[item.channel, date].filter(Boolean).join(" · ")}</p>
    {item.description ? <div className="rounded-lg bg-muted p-4 text-sm text-muted-foreground">{item.description}</div> : null}
  </section>;
}

const PAGE_FRESH_MS = 5 * 60_000;
const ArrowLeftIcon = getIcon("arrow-left");
const SearchIcon = getIcon("search");

export function audioSidebarActivePage(pageId: string, search: string): string {
  if (pageId !== "create") return pageId;
  const make = new URLSearchParams(search).get("make");
  return make === "sound" ? "sound-effects" : make === "voice" ? "voices" : "create";
}

/** The advice chips the Weather app's details carry (the host builds them as short labels); anything else draws nothing. */
function weatherChips(value: unknown): Array<{ id: string; label: string; icon?: string }> {
  return Array.isArray(value) ? value.filter((item): item is { id: string; label: string; icon?: string } => !!item && typeof item.id === "string" && typeof item.label === "string") : [];
}

function weatherLocation(place: { id: string; label: string; geo?: { lat?: number; lon?: number; area?: string | null } | null }, props: Record<string, unknown>): WeatherLocation {
  const current = (props.current && typeof props.current === "object" ? props.current : {}) as Record<string, unknown>;
  const daily = Array.isArray(props.daily) ? props.daily as Array<Record<string, unknown>> : [];
  const hourly = Array.isArray(props.hourly) ? props.hourly as Array<Record<string, unknown>> : [];
  const details = (props.details && typeof props.details === "object" ? props.details : {}) as Record<string, unknown>;
  const number = (source: Record<string, unknown>, key: string) => typeof source[key] === "number" ? source[key] as number : undefined;
  const numeric = (source: Record<string, unknown>, key: string) => {
    const value = source[key];
    return typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : undefined;
  };
  const string = (source: Record<string, unknown>, key: string) => typeof source[key] === "string" ? source[key] as string : undefined;
  const clock = (value: string) => {
    const match = /T(\d{2}):(\d{2})/.exec(value);
    if (!match) return value;
    return formatDate(Date.UTC(2020, 0, 1, Number(match[1]), Number(match[2])), { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  };
  const hasWeather = number(current, "temp") !== undefined && string(current, "condition") !== undefined;
  return { id: place.id, city: place.label.replace(/ \(home\)$/, ""), state: place.geo?.area ?? undefined, latitude: place.geo?.lat, longitude: place.geo?.lon, timezone: string(details, "timezone"), isMyLocation: place.label.endsWith(" (home)"), detail: hasWeather ? {
    temp: number(current, "temp")!, condition: string(current, "condition")!, code: numeric(current, "code") ?? 3, isDay: current.is_day !== false && current.is_day !== 0 && current.is_day !== "0",
    high: number(daily[0] ?? {}, "high"), low: number(daily[0] ?? {}, "low"),
    hourly: hourly.map((hour) => ({ time: clock(String(hour.time ?? "")), temp: Number(hour.temp ?? 0), pop: number(hour, "pop") })),
    daily: daily.map((day) => ({ date: String(day.date ?? ""), high: Number(day.high ?? 0), low: Number(day.low ?? 0), code: Number(day.code ?? 3), pop: number(day, "pop") })),
    feelsLike: number(details, "feels_like"), humidity: number(details, "humidity"), precipitation: number(details, "precipitation"),
    wind: number(details, "wind_speed") !== undefined ? { speed: number(details, "wind_speed")!, direction: number(details, "wind_direction") ?? 0 } : undefined,
    pressure: number(details, "pressure"), visibility: number(details, "visibility") === undefined ? undefined : number(details, "visibility")! / 1000,
    sunrise: string(details, "sunrise") ? clock(string(details, "sunrise")!) : undefined, sunset: string(details, "sunset") ? clock(string(details, "sunset")!) : undefined, uvIndex: number(details, "uv_index"),
    moon: moonDetail(details.moon),
  } : undefined, localTime: string(details, "timezone") ? formatTime(new Date(), { timeZone: string(details, "timezone") }) : undefined };
}

/** The Weather moon tile's data from a page document's `moon` object; the next full and new moon dates ride along only when they are strings. */
function moonDetail(value: unknown): { phase: string; illumination: number; nextFull?: string; nextNew?: string } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const moon = value as Record<string, unknown>;
  if (typeof moon.phase !== "string" || typeof moon.illumination !== "number") return undefined;
  return { phase: moon.phase, illumination: moon.illumination, ...(typeof moon.nextFull === "string" ? { nextFull: moon.nextFull } : {}), ...(typeof moon.nextNew === "string" ? { nextNew: moon.nextNew } : {}) };
}

/** One page document of a package app. A document the interpreter cannot parse is an error state with a retry, never a crashed page. */
/** Page titles that name a kind of page, not a place: never drawn as the app's title. */
// Matches the title text the package manifest sends (data, English), so these stay literal.
const GENERIC_PAGE_TITLES: ReadonlySet<string> = new Set(["Channel", "Story"]);

/** The title that says where the person is inside an app with a sidebar column: the chosen row's label, else the page's own title
 * unless that only names a kind of page. Undefined when neither says anything, so the app keeps its name for assistive technology. */
export function contextTitleFor(activeLabel: string | undefined, pageTitle: string | undefined): string | undefined {
  if (activeLabel) return activeLabel;
  return pageTitle && !GENERIC_PAGE_TITLES.has(pageTitle) ? pageTitle : undefined;
}

export function shouldShowPackageBack(packageId: string, pageId: string, search: string, detail: boolean, controlsRow: boolean): boolean {
  const openStudioClip = /^(video|image)$/.test(packageId) && pageId === "studio" && new URLSearchParams(search).has("clip");
  return detail && !controlsRow && !openStudioClip;
}

function appPageQuery(packageId: string, pageId: string) {
  return {
    queryKey: ["app-page", packageId, pageId],
    queryFn: async () => {
      const doc = await api.appPage(packageId, pageId);
      if (!PageNodeSchema.safeParse(doc).success) throw new Error(i18n._({ id: "This app's page is not valid.", message: "This app's page is not valid." }));
      return doc;
    },
    staleTime: PAGE_FRESH_MS,
  };
}

/** Every page of this app the person can reach from its tabs or its sidebar: the index, the sections, the sidebar's page entries, and the
 * pages its entries and search open. */
function pagesOf(app: NonNullable<ReturnType<typeof useAppRows>>[number]): string[] {
  const ids = new Set<string>(["index", ...app.sections.map((section) => section.page)]);
  const base = `/apps/${app.package}`;
  const fromAction = (action: unknown): void => {
    const to = typeof action === "object" && action !== null ? (action as { navigate?: { to?: unknown } }).navigate?.to : undefined;
    if (typeof to !== "string") return;
    if (to === base) ids.add("index");
    else if (to.startsWith(`${base}/`)) ids.add(to.slice(base.length + 1).split("/")[0] ?? "");
  };
  for (const group of app.sidebar?.groups ?? []) {
    for (const entry of group.pages ?? []) ids.add(entry.page);
    const rows = group.rows as { open?: unknown; manage?: { open?: unknown } } | undefined;
    fromAction(rows?.open);
    fromAction(rows?.manage?.open);
  }
  fromAction((app.sidebar?.search as { submit?: unknown } | undefined)?.submit);
  ids.delete("");
  return [...ids].sort();
}

/** APP-KIND-04: one route, `apps/*`, for every installed package app. `/apps/<package>` opens its `index` page and
 * `/apps/<package>/<page>` another of its pages. The page is a spec `page` document the hub serves
 * (`GET /api/plugins/:id/pages/:pageId`), drawn by the kit's SchemaPage inside the package scope: it can read only
 * its own package and navigate only inside its own app. Home holds no per-package code. An unknown, hidden,
 * disabled or uninstalled app or page is the same "not found" page. */
/** The reader keeps its own speech context (the dev server loads the package-path copy and the kit's own copy as two objects), so the
 * shell's Listen status is handed over here, beside the page that holds the reader. */
/** The Podcasts pages that draw extra blocks under the schema page (break list, skip controls, time saved) scroll as one column,
 * so the extras never squeeze the page above them into a thin strip. */
function PodcastScroll({ on, children }: { on: boolean; children: React.ReactNode }) {
  return on ? <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto pb-(--phone-nav-offset) [&>*]:!h-auto [&>*]:flex-none" data-slot="podcast-scroll">{children}{/* A phone browser's own bottom bar can cover the last rows even past the phone nav padding, so the column ends with a little more room. */}<div aria-hidden="true" className="min-h-16 shrink-0 sm:hidden" /></div> : <>{children}</>;
}

function ArticleSpeechBridge({ children }: { children: React.ReactNode }) {
  const speech = useContext(ListenStatusContext);
  return <ArticleSpeechContext.Provider value={speech}>{children}</ArticleSpeechContext.Provider>;
}

export function PackageAppPage({ person, tourRunner }: { person: Roster; tourRunner: ReturnType<typeof useTourRunner> }) {
  const splat = useParams()["*"] ?? "";
  const [packageId = "", pageSegment = ""] = splat.split("/").filter(Boolean);
  const pageId = pageSegment || "index";
  const [weatherSelectedId, setWeatherSelectedId] = useState("");
  const [weatherSearch, setWeatherSearch] = useState("");
  const [weatherMessage, setWeatherMessage] = useState("");
  const [weatherProblem, setWeatherProblem] = useState("");
  const [weatherResults, setWeatherResults] = useState<Array<{ name: string; area: string | null; lat: number; lon: number }>>([]);
  const weatherPlaces = useQuery({ queryKey: ["weather-places", person.id], queryFn: () => api.appData<{ rows: Array<{ id: string; label: string }> }>("weather", "places"), staleTime: PAGE_FRESH_MS, enabled: packageId === "weather" && pageId === "index" });
  const weatherEntities = useQuery({ queryKey: ["weather-place-entities", person.id], queryFn: () => api.entities("place"), enabled: packageId === "weather" && pageId === "index" });
  const weatherSettings = useQuery({ queryKey: ["settings-values", `person:${person.id}`], queryFn: () => api.settingsValues(`person:${person.id}`), enabled: packageId === "weather" && pageId === "index" });
  const weatherHomeId = weatherSettings.data?.find((row) => row.key === "household.home")?.value;
  const weatherUnit = weatherSettings.data?.find((row) => row.key === "weather.unit")?.value === "celsius" ? "celsius" : "fahrenheit";
  const weatherVisiblePlaces = (weatherPlaces.data?.rows ?? []).map((place) => {
    const entity = weatherEntities.data?.find((row) => row.id === place.id);
    return { ...place, geo: entity?.geo ? { lat: Number(entity.geo.lat), lon: Number(entity.geo.lon), area: entity.geo.area } : null };
  });
  const weatherForecasts = useQueries({ queries: weatherVisiblePlaces.map((place) => ({
    queryKey: ["weather-details", person.id, place.id, weatherUnit],
    enabled: packageId === "weather" && pageId === "index",
    queryFn: async () => {
      const data = await api.appData<{ blocks?: Array<{ props?: Record<string, unknown> }>; details?: Record<string, unknown> }>("weather", "forecast", { place: place.id });
      return { location: weatherLocation(place, { ...(data.blocks?.[0]?.props ?? {}), details: data.details }), advice: weatherChips(data.details?.advice), summary: typeof data.details?.summary === "string" ? data.details.summary : undefined };
    },
  })) });
  const weatherSearchQuery = useQuery({ queryKey: ["weather-search", weatherSearch], queryFn: () => api.searchPlaces(weatherSearch), enabled: packageId === "weather" && pageId === "index" && weatherSearch.trim().length > 1 });
  const weatherLocations = dedupeLocations(weatherVisiblePlaces.map((place, index) => weatherForecasts[index]?.data?.location ?? weatherLocation(place, {})).filter((place) => place.detail));
  // AUDIT-UI-01: until the places and the first forecast answer there is nothing to draw; show the loading skeleton, never a blank page.
  const weatherPage = packageId === "weather" && pageId === "index";
  const weatherLoading = weatherPage && (weatherPlaces.isPending || weatherEntities.isPending || (weatherLocations.length === 0 && weatherForecasts.some((query) => query.isPending)));
  const weatherSelectedPlace = weatherLocations.find((place) => place.id === weatherSelectedId) ?? weatherLocations[0];
  const weatherSelectedForecast = weatherForecasts.find((query) => query.data?.location.id === weatherSelectedPlace?.id)?.data;
  const weatherAlertsQuery = useQuery({ queryKey: ["scene-weather-alerts", person.id], queryFn: () => api.sceneWeatherAlerts(), staleTime: PAGE_FRESH_MS, enabled: packageId === "weather" && pageId === "index" });
  const mostSevereWeatherAlert = [...(Array.isArray(weatherAlertsQuery.data) ? weatherAlertsQuery.data : [])].sort((a, b) => ({ extreme: 4, severe: 3, moderate: 2, minor: 1 }[b.severity] ?? 0) - (({ extreme: 4, severe: 3, moderate: 2, minor: 1 }[a.severity]) ?? 0))[0];
  const weatherSelectedAdvice = weatherSelectedForecast?.advice;
  const rows = useAppRows();
  const app = rows?.find((row) => row.package === packageId);
  useTabItem(app?.label ?? i18n._({ id: "Apps", message: "Apps" }));

  const page = useQuery({ ...appPageQuery(packageId, pageId), enabled: packageId !== "", retry: false });

  // A page document is static until the package changes, so every page this app can open is fetched once, up front: moving between its
  // pages then shows the next page at once instead of replacing the whole panel with a loading skeleton while its document loads.
  const queryClient = useQueryClient();
  const preload = app ? pagesOf(app).join(",") : "";
  useEffect(() => {
    if (packageId === "" || preload === "") return;
    for (const id of preload.split(",")) void queryClient.prefetchQuery(appPageQuery(packageId, id));
  }, [queryClient, packageId, preload]);

  // MEDIA-VIDEOS-01: a page opened by link (`/apps/video/watch?id=...`, a reload, a shared address) starts with its query as the page
  // state, which is where the kit's SchemaPage reads a `navigate` action's state. The page waits one render for it, so a data call
  // never goes out without its `$state.id`.
  const location = useLocation();
  const navigate = useNavigate();
  const mediaDemo = mediaDemoOf(location.search, import.meta.env.DEV);
  const media = isMediaApp(packageId);
  const hubActive = useMediaHubActive();
  const familyHeader = usesFamilyHeader(packageId);
  // On a phone the app's name and its two icon buttons live in the shell's top bar, not in a row of the page.
  const phone = useIsPhoneLayout();
  const inShellBar = phone && app !== undefined;
  useHeaderExtra(PackageAppHeaderLeft, PackageAppHeaderActions);
  // PHONE-05-AMEND-01: a phone keeps the shell's main-apps bar only. An app's sections show in its own screen as the pill tab row under the header (AppToolbar);
  // Search sits in the header beside the companion when the app has a search page; a page that plays something (a video, a book) draws no extra row.
  const phoneSearchTo = inShellBar && app && !isMediaPlayPage(packageId, pageId) && pagesOf(app).includes("search") ? `${app.to}/search` : undefined;
  // The reader draws its own Back and action pill, so on a phone the shell bar shrinks to the menu button and the pill sits beside it
  // (packageAppNews.css) instead of under an empty bar.
  const readingStory = packageId === "news" && pageId === "story";
  const detail = pageId !== "index" && !app?.sections.some((section) => section.page === pageId && !(media && section.page === "station")) && !readingStory;
  // A detail page's Back lives in the shell header row on a phone (no empty band under it); only a media play page keeps a row,
  // because it carries Search and Minimize beside Back.
  const controlsRow = detail && media && packageId !== "audio" && isMediaPlayPage(packageId, pageId);
  // Every package app reads its query as page state, so a reload or a shared link opens the same item.
  const urlState = packageId !== "";
  const queryState = useMemo<Record<string, string>>(() => (urlState ? Object.fromEntries(new URLSearchParams(location.search)) : {}), [urlState, location.search]);
  const hasQuery = Object.keys(queryState).length > 0;
  const arrived = (location.state as { pageState?: Record<string, unknown> } | null)?.pageState;
  const sameQuery = hasQuery && arrived !== undefined && Object.entries(queryState).every(([name, value]) => String(arrived[name]) === value);
  useEffect(() => {
    if (hasQuery && !sameQuery) navigate(`${location.pathname}${location.search}`, { replace: true, state: { pageState: { ...arrived, ...queryState } } });
  }, [hasQuery, sameQuery, location.pathname, location.search, arrived, queryState, navigate]);
  // APP-URL-01: a page a `navigate` action opened with state (a story's id, a channel's kind and key, a search's text) writes that state
  // into its own address, replacing the entry in place, so the address bar always names the item: it reloads, shares and goes back to it.
  useEffect(() => {
    if (packageId === "" || location.search !== "" || arrived === undefined) return;
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(arrived)) if (typeof value === "string" && value !== "") params.set(name, value);
    const search = params.toString();
    if (search) navigate(`${location.pathname}?${search}`, { replace: true, state: location.state });
  }, [packageId, location.pathname, location.search, location.state, arrived, navigate]);

  // MEDIA-HEADER-01: the header mode the address is in; the column draws that mode's groups and the groups every mode shares.
  const mode = resolveMode(app?.header, app?.sidebar, pageId, app?.header?.modes ? rememberedMode(person.id, packageId) : null);
  const sidebar = useMemo(() => sidebarInMode(app?.sidebar, mode), [app?.sidebar, mode]);
  const modeLanding = app?.header?.modes?.find((entry) => entry.id === mode)?.page;
  useEffect(() => { if (mode && app?.header?.modes && (pageId === modeLanding || sidebar?.groups.some((group) => group.mode === mode && group.pages?.some((entry) => entry.page === pageId)))) rememberMode(person.id, packageId, mode); }, [mode, modeLanding, pageId, person.id, packageId]); // eslint-disable-line react-hooks/exhaustive-deps -- remembers only a mode the address chose
  const onMode = useMemo(() => (id: string) => {
    const target = app?.header?.modes?.find((entry) => entry.id === id);
    if (!target || !app) return;
    rememberMode(person.id, packageId, id);
    navigate(target.page === "index" ? app.to : `${app.to}/${target.page}`);
  }, [app, person.id, packageId, navigate]);
  const arrivedState = (location.state as { pageState?: Record<string, unknown> } | null)?.pageState ?? {};
  // The kit drops a typed query from the address once it writes its other choices there, so the header remembers it while this page is open.
  const askedQuery = useRef("");
  if (pageId !== "search") askedQuery.current = "";
  else askedQuery.current = packageSearchQuery(location.search, arrivedState) || askedQuery.current;
  const searchQuery = pageId === "search" ? askedQuery.current : undefined;
  const sidebarFull = useAppSidebar(app, sidebar, pageId, arrivedState, person.id);
  const audioMake = packageId === "audio" && pageId === "create" ? new URLSearchParams(location.search).get("make") : null;
  const audioActivePage = audioSidebarActivePage(pageId, location.search);
  const resolvedSidebarFull = audioMake && sidebarFull ? {
    ...sidebarFull,
    groups: (sidebarFull.groups ?? []).map((group) => ({
      ...group,
      items: group.items.map((item) => ({ ...item, active: item.id === audioActivePage })),
    })),
  } : sidebarFull;
  // An app whose header carries the search draws it there, not a second time in the column.
  const sidebarProps = resolvedSidebarFull && app?.header?.search ? { ...resolvedSidebarFull, search: undefined } : resolvedSidebarFull;
  // The YouTube home page carries its own search (suggestions, pasted links): a second box in the header would repeat it.
  const searchTo = packageId === "video" && pageId === "youtube-home" ? undefined : navigateTo(app?.sidebar?.search);
  const pageDoc = page.data as { title?: string; body?: Array<{ type?: string }> } | undefined;
  const activeLabel = sidebarProps?.groups?.flatMap((group) => group.items).find((item) => item.active)?.label;
  const categoryTitle = packageId === "podcasts" && pageId === "search" && typeof arrivedState.category === "string" ? arrivedState.category : undefined;
  const contextTitle = categoryTitle ?? (sidebarProps ? contextTitleFor(activeLabel, pageDoc?.title) : undefined);
  useEffect(() => {
    const headerState = app ? { to: app.to, label: app.label, detail, ...(shouldShowPackageBack(packageId, pageId, location.search, detail, controlsRow) ? { back: app.to } : {}), ...(phoneSearchTo ? { phoneSearchTo } : {}), ...(contextTitle ? { title: contextTitle } : {}), ...(app.settings_area?.id ? { settingsArea: app.settings_area.id } : {}), ...(app.header ? { header: app.header, ...(mode ? { mode, onMode } : {}), ...(searchTo ? { searchTo } : {}) } : {}), ...(searchQuery !== undefined ? { searchQuery } : {}) } : null;
    publishPackageAppHeader(headerState ? { ...headerState, ...packageHeaderTourData(headerState, location.pathname, tourRunner) } : null);
    return () => publishPackageAppHeader(null);
  }, [app?.to, app?.label, app?.settings_area?.id, app?.header, contextTitle, mode, onMode, searchTo, detail, controlsRow, phoneSearchTo, packageId, pageId, location.search, location.pathname, searchQuery, tourRunner.availableTours, tourRunner.replay]); // eslint-disable-line react-hooks/exhaustive-deps -- app is read through its own fields

  if (packageId === "" || (page.error instanceof ApiError && page.error.status === 404)) return <NotFoundPage />;

  // NEWS-ARTICLE-PANE-01: with a sidebar column the app's title names where the person is (the chosen row: Today, My Mix, Saved, a
  // topic, a source), never the app's own name, which the column already carries. A page whose body draws its own header (a story
  // feed or an article) keeps its title for assistive technology only, so the same words are not drawn twice.
  const content = (
    <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", packageId === "audio" && pageId === "play" && "relative z-10 overflow-y-auto", !readingStory && "gap-2", (sidebarProps || media) && !readingStory && "lg:p-4 lg:ps-6", (sidebarProps || media) && !readingStory && "py-4")} data-testid="package-app" data-package={packageId}>
      <PackageHeaderTourPrompt state={{ to: app?.to ?? "", label: app?.label ?? "" }} person={person} pathname={location.pathname} availableTours={tourRunner.availableTours} replay={tourRunner.replay} />
      {controlsRow ? <div data-slot="page-controls" data-testid="page-controls" data-header-flat="" className="sm:hidden"><Button type="button" variant="ghost" size="icon-lg" aria-label={i18n._({ id: "Back", message: "Back" })} onClick={() => navigateBack(navigate, app?.to ?? `/apps/${packageId}`)}><ArrowLeftIcon aria-hidden="true" /></Button><span className="ms-auto flex items-center gap-2">{app && pagesOf(app).includes("search") ? <Button type="button" variant="ghost" size="icon-lg" data-testid="play-page-search" aria-label={i18n._({ id: "Search {name}", message: "Search {name}", values: { name: app.label } })} onClick={() => navigate(`${app.to}/search`)}><SearchIcon aria-hidden="true" /></Button> : null}<MinimizeButton appHome={`/apps/${packageId}`} /></span></div> : null}
      {app ? <AppToolbar inShellBar={inShellBar} hideSectionsOnWide={sidebar !== undefined} to={app.to} homeLabel={modeLanding && modeLanding !== "index" ? null : appHomeLabel(packageId, media)} sections={chipSections(app.sections, sidebar?.groups, !!app.header?.modes)} current={pageId} familyHeader={familyHeader} /> : null}
      <AsyncState
        data={page.isError ? null : page.data}
        error={page.isError}
        isFetching={page.isFetching}
        onRetry={() => page.refetch()}
        errorMessage={i18n._({ id: "Could not open this app. Check your connection and try again.", message: "Could not open this app. Check your connection and try again." })}
        loadingLabel={i18n._({ id: "Opening the app", message: "Opening the app" })}
        loadingShape="page"
      >
        {(shown) => { let doc: unknown = phoneSearchTo && pageId !== "search" ? withoutSearchBox(shown) : shown;
          if (mediaDemo === "confirm" && packageId === "video" && pageId === "create" && doc && typeof doc === "object") {
            const pageDoc = doc as { body?: unknown[] };
            doc = { ...pageDoc, body: (pageDoc.body ?? []).map((node) => node && typeof node === "object" && (node as { type?: string }).type === "prompt_bar" ? { ...(node as Record<string, unknown>), disabled_reason: undefined, confirm: { when: [{ state: "seconds", gte: 0 }], title: "Start this video?", body: "This longer video may take a while to make. Start it now?", start_label: "Start", cancel_label: "Cancel" }, submit: { navigate: { to: "/apps/video/demo-started" } } } : node) };
          }
          if (mediaDemo === "confirm" && packageId === "video" && pageId === "demo-started") {
            doc = { type: "page", id: "demo-started", title: "Video demo", body: [{ type: "empty_state", icon: "film", text: "Demo complete. No video job was sent." }] };
          }
          return (hasQuery && !sameQuery ? null : <PodcastScroll on={packageId === "podcasts" && ["episode", "skip", "stats", "show", "index", "new-episodes", "search"].includes(pageId)}>
          {packageId === "podcasts" && pageId === "index" ? <PodcastHome /> : null}
          {packageId === "podcasts" && pageId === "new-episodes" ? <PodcastNew /> : null}
          {packageId === "podcasts" && (pageId === "episode" || pageId === "play") ? <EpisodeHeaderBar id={new URLSearchParams(location.search).get("id") ?? String((location.state as { pageState?: { id?: string } } | null)?.pageState?.id ?? "")} /> : null}
          {packageId === "podcasts" && pageId === "show" ? <PodcastShowHeader showId={String(arrivedState.id ?? new URLSearchParams(location.search).get("id") ?? "")} /> : null}
          {packageId === "podcasts" && pageId === "show" ? <PodcastShowToolbar /> : null}
          {packageId === "podcasts" && pageId === "search" && (arrivedState.genre || new URLSearchParams(location.search).get("genre")) ? <h2 className="px-4 pt-4 text-title font-semibold">{String(arrivedState.category ?? new URLSearchParams(location.search).get("category") ?? "")}</h2> : null}
          {packageId === "podcasts" && pageId === "categories" ? <PodcastCategoriesPage /> : packageId === "podcasts" && pageId === "filters" ? <PodcastFiltersPage /> : packageId === "podcasts" && pageId === "search" && !arrivedState.genre && !new URLSearchParams(location.search).get("genre") ? <PodcastSearch /> : isStudioPage(packageId, pageId) ? <MusicStudioPage pageId={pageId} search={location.search} adult={person.age_band === "adult"} /> : packageId === "weather" && pageId === "index" ? null : <ErrorBoundary key={`${packageId}/${pageId}`} region={{ label: pageDoc?.title ?? app?.label ?? "Page" }} fallback={<div><p>{i18n._({ id: "{label} did not load. Check your connection, then try again.", message: "{label} did not load. Check your connection, then try again.", values: { label: pageDoc?.title ?? app?.label ?? "Page" } })}</p><Button variant="ghost" onClick={() => void page.refetch()}>{i18n._({ id: "Try again", message: "Try again" })}</Button></div>}><ArticleSpeechBridge><SchemaPage key={`${packageId}/${pageId}`} page={doc} packageId={packageId} hideTitle sidebar={sidebarProps !== null} /></ArticleSpeechBridge></ErrorBoundary>}
          {media && packageId !== "audio" && isMediaPlayPage(packageId, pageId) ? <div className="flex max-sm:hidden"><MinimizeButton appHome={`/apps/${packageId}`} /></div> : null}
          {packageId === "podcasts" && pageId === "episode" ? <EpisodeSkipPrep id={new URLSearchParams(location.search).get("id") ?? String((location.state as { pageState?: { id?: string } } | null)?.pageState?.id ?? "")} /> : null}
          {packageId === "podcasts" && pageId === "skip" ? <PodcastSkipSettingsPage person={person} showId={new URLSearchParams(location.search).get("show") ?? (String((location.state as { pageState?: { show?: string } } | null)?.pageState?.show ?? "") || undefined)} /> : null}
          {packageId === "podcasts" && pageId === "stats" ? <PodcastTimeSaved person={person} /> : null}
          {packageId === "podcasts" && pageId === "show" ? <PodcastShowSkipSettingsAction person={person} showId={new URLSearchParams(location.search).get("id") ?? String((location.state as { pageState?: { id?: string } } | null)?.pageState?.id ?? "")} /> : null}
          {packageId === "video" && pageId === "watch" ? <VideoDetails id={new URLSearchParams(location.search).get("id") ?? String((location.state as { pageState?: { id?: string } } | null)?.pageState?.id ?? "")} /> : null}
          {packageId === "audio" && pageId === "play" ? <MusicVisualizerSection id={new URLSearchParams(location.search).get("id") ?? String((location.state as { pageState?: { id?: string } } | null)?.pageState?.id ?? "")} /> : null}
          {packageId === "weather" && pageId === "index" ? <>
            {weatherProblem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={weatherProblem} /> : null}{weatherMessage ? <p role="status" className="text-sm text-muted-foreground">{weatherMessage}</p> : null}
            {weatherLoading ? <RouteSkeleton label={i18n._({ id: "Loading weather", message: "Loading weather" })} /> : <WeatherForecastPage locations={weatherLocations} alert={mostSevereWeatherAlert ? { title: mostSevereWeatherAlert.event, text: mostSevereWeatherAlert.headline, severity: mostSevereWeatherAlert.severity === "severe" || mostSevereWeatherAlert.severity === "extreme" ? "severe" : mostSevereWeatherAlert.severity === "moderate" ? "warn" : "info" } : undefined} selectedId={weatherSelectedPlace?.id} onSelect={(id: string) => { if (id) setWeatherSelectedId(id); }} onSearch={(value: string) => { setWeatherSearch(value); setWeatherResults([]); setWeatherMessage(""); }} searchResults={(weatherSearchQuery.data ?? weatherResults).map((r) => ({ id: `${r.lat.toFixed(2)},${r.lon.toFixed(2)}`, city: r.name, state: r.area ?? undefined, latitude: r.lat, longitude: r.lon }))} onSelectResult={async (result) => {
              setWeatherMessage("");
              const latitude = Number(result.latitude!.toFixed(2)); const longitude = Number(result.longitude!.toFixed(2));
              const sameSpot = (geo: { lat?: number; lon?: number } | null | undefined) => geo?.lat !== undefined && geo.lon !== undefined && geo.lat.toFixed(2) === latitude.toFixed(2) && geo.lon.toFixed(2) === longitude.toFixed(2);
              const duplicate = weatherVisiblePlaces.find((place) => place.id === result.id || sameSpot(place.geo)) ?? (weatherHomeId ? weatherEntities.data?.find((place) => place.id === weatherHomeId && sameSpot(place.geo)) : undefined);
              if (duplicate || result.id === weatherHomeId) {
                const duplicateName = duplicate && "label" in duplicate ? duplicate.label.replace(/ \(home\)$/, "") : duplicate?.name;
                setWeatherMessage(i18n._({ id: "{place} is already in your list.", message: "{place} is already in your list.", values: { place: duplicateName ?? result.city } }));
              } else {
                const entity = await api.createEntity({ kind: "place", name: result.city, place_kind: "map", scope: "person", geo: { lat: latitude, lon: longitude, precision: "exact", area: result.state ?? null, from: "search" } });
                const ids = (weatherPlaces.data?.rows ?? []).map((row) => row.id);
                if (!ids.includes(entity.id)) await api.setSetting(`person:${person.id}`, "weather.places", [...ids, entity.id]);
                await queryClient.invalidateQueries({ queryKey: ["weather-places", person.id] });
              }
              setWeatherSearch(""); setWeatherResults([]);
            }} onAddLocation={() => { if (weatherSearch.trim()) void weatherSearchQuery.refetch().then(({ data }) => setWeatherResults(data ?? [])); }} onRemoveLocation={(id) => {
              const location = weatherLocations.find((place) => place.id === id);
              if (id === weatherHomeId || (weatherPlaces.data?.rows ?? []).find((place) => place.id === id)?.label.endsWith(" (home)")) {
                setWeatherMessage(i18n._({ id: "{place} is your home place. Change it in Settings, System.", message: "{place} is your home place. Change it in Settings, System.", values: { place: location?.city ?? i18n._({ id: "This place", message: "This place" }) } })); return;
              }
              setWeatherMessage("");
              setWeatherProblem("");
              void api.deleteEntity(id).then(async () => {
                await queryClient.invalidateQueries({ queryKey: ["weather-places", person.id] });
                await queryClient.invalidateQueries({ queryKey: ["weather-place-entities", person.id] });
                setWeatherMessage(i18n._({ id: "{place} removed from your list.", message: "{place} removed from your list.", values: { place: location?.city ?? i18n._({ id: "Place", message: "Place" }) } }));
              }).catch((error: unknown) => setWeatherProblem(errorLine(error, i18n._({ id: "Could not remove this place.", message: "Could not remove this place." }))));
            }} locale={navigator.language} unit={weatherUnit === "celsius" ? "C" : "F"} advice={weatherSelectedAdvice} summary={weatherSelectedForecast?.summary} />}
          </> : null}
        </PodcastScroll>); }}
      </AsyncState>
    </div>
  );
  // NEWS-SIDEBAR-01: an app that declares a sidebar gets its own column beside the content from wide screens up (the kit's one
  // section sidebar); its section tabs give way to it there, and a phone keeps them.
  const framed = sidebarProps ? (
    <div className="flex min-h-0 min-w-0 flex-1" data-workspace-fill="" data-slot="package-app-frame" data-testid="package-app-frame">
      <SectionSidebar standalone density="compact" {...sidebarProps} />
      {content}
    </div>
  ) : content;
  return media && hubActive ? <MediaHubFrame packageId={packageId} railed={sidebarProps !== null}>{framed}</MediaHubFrame> : framed;
}

/** Where an app's search sends the typed words: the search node's `submit` navigate target. */
function navigateTo(search: unknown): string | undefined {
  const target = navigateOf((search as { submit?: unknown } | undefined)?.submit);
  return target?.to;
}

/** A page document without its search box: on a phone the header's Search button takes its place. */
function withoutSearchBox(doc: unknown): unknown {
  const page = doc as { body?: Array<{ type?: string }> };
  return Array.isArray(page.body) ? { ...page, body: page.body.filter((node) => node.type !== "search") } : doc;
}

/** The app's own sections as tabs (when it has any). */
function AppToolbar({ inShellBar = false, sectionsInBar = false, hideSectionsOnWide = false, to, homeLabel, sections, current, familyHeader }: { inShellBar?: boolean; sectionsInBar?: boolean; hideSectionsOnWide?: boolean; to: string; homeLabel: string | null; sections: Array<{ page: string; label: string }>; current: string; familyHeader: boolean }) {
  const navigate = useNavigate();
  const activeTabRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const activeTab = activeTabRef.current;
    if (activeTab && typeof activeTab.scrollIntoView === "function") activeTab.scrollIntoView({ inline: "center", block: "nearest" });
  }, [current]);
  // MEDIA-POLISH-01: a media app's own header, as the native app has it (YouTube's): its name large with its icon controls on the
  // end side, then its sections as chip tabs. The play page has no header: the picture starts the page.
  if (familyHeader) {
    if (isMediaPlayPage(to.split("/")[2] ?? "", current)) return null;
    const tabs = sections.length > 0 ? (
      <div className={cn("-mx-4 min-w-0 overflow-x-auto overflow-y-hidden overscroll-x-contain px-4 touch-pan-x lg:mx-0 lg:px-0", hideSectionsOnWide && "lg:hidden")} data-slot="app-section-tabs">
        <Tabs value={current} onValueChange={(value) => navigate(value === "index" ? to : `${to}/${String(value)}`)}>
          <TabsList variant="pill" aria-label={i18n._({ id: "Sections", message: "Sections" })}>
            {homeLabel !== null ? <TabsTrigger ref={current === "index" ? activeTabRef : undefined} value="index">{homeLabel}</TabsTrigger> : null}
            {sections.map((section) => (
              <TabsTrigger ref={current === section.page ? activeTabRef : undefined} key={section.page} value={section.page}>{section.label}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
    ) : null;
    // In the shell bar (a phone) the title and icon buttons are drawn there; only the section tabs stay in the page.
    if (inShellBar) return tabs && !sectionsInBar ? <div className="flex flex-col gap-2 px-4 lg:px-0">{tabs}</div> : null;
    return tabs ? <div className="flex flex-col gap-2 px-4 lg:px-0">{tabs}</div> : null;
  }
  if (inShellBar) {
    if (sections.length === 0 || sectionsInBar) return null;
    return (
      <div className="-mx-4 min-w-0 overflow-x-auto overflow-y-hidden overscroll-x-contain px-4 touch-pan-x" data-slot="app-section-tabs">
        <Tabs value={current} onValueChange={(value) => navigate(value === "index" ? to : `${to}/${String(value)}`)}>
          <TabsList variant="pill" aria-label={i18n._({ id: "Sections", message: "Sections" })}>
            {homeLabel !== null ? <TabsTrigger ref={current === "index" ? activeTabRef : undefined} value="index">{homeLabel}</TabsTrigger> : null}
            {sections.map((section) => (
              <TabsTrigger ref={current === section.page ? activeTabRef : undefined} key={section.page} value={section.page}>{section.label}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {sections.length > 0 ? (
        <div className={hideSectionsOnWide ? "lg:hidden" : undefined} data-slot="app-section-tabs">
          <Tabs value={current} onValueChange={(value) => navigate(value === "index" ? to : `${to}/${String(value)}`)}>
            <TabsList variant="line" aria-label={i18n._({ id: "Sections", message: "Sections" })}>
              {homeLabel !== null ? <TabsTrigger value="index">{homeLabel}</TabsTrigger> : null}
              {sections.map((section) => (
                <TabsTrigger key={section.page} value={section.page}>{section.label}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      ) : <span />}
    </div>
  );
}
