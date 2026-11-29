import { useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { EpisodeRow } from "@maipai/ui/src/primitives/EpisodeRow";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { getIcon } from "@maipai/ui/src/icons";
import { MediaHostContext } from "@maipai/ui/src/schema/mediaHost";
import { api } from "@/lib/api";
import { useArtPalette } from "@/lib/media/artPalette";
import { PodcastArt } from "@/shell/pages/PodcastArt";
import { PodcastCategoriesPage } from "@/shell/pages/PodcastCategoriesPage";

const PlayIcon = getIcon("play");

type Row = { remote?: boolean; id: string; title: string; channel?: string; author?: string; thumbnail?: string | null; feed_url?: string; meta?: string; summary?: string; remaining?: string; progress?: number; duration_s?: number; unplayed?: string; followed?: boolean; played?: boolean };

const t = (id: string) => i18n._({ id, message: id });

/** The show an episode row belongs to: its channel, else the part of the meta line after the date, else its own title. */
const showNameOf = (row: Row) => row.channel || (row.meta ?? "").split(" · ").slice(1).join(" · ") || row.title;

/** Package data rows for a page block; an error or no answer is an empty list, so the block simply draws nothing. */
function useRows(key: string, dataId: string, params: Record<string, unknown>, enabled = true) {
  return useQuery({ queryKey: ["podcasts", "browse", key, dataId, params], queryFn: async () => { try { return await api.appData<Row[]>("podcasts", dataId, params); } catch { return []; } }, enabled, staleTime: 60_000 });
}

function useOpen() {
  const navigate = useNavigate();
  return {
    show: (row: Row) => navigate("/apps/podcasts/show", { state: { pageState: { id: row.feed_url || row.id } } }),
    episode: (row: Row) => navigate("/apps/podcasts/episode", { state: { pageState: { id: row.id } } }),
  };
}

function Shelf({ heading, children, className = "" }: { heading: string; children: ReactNode; className?: string }) {
  return <section aria-label={heading} className={`flex flex-col gap-3 px-4 pt-6 ${className}`}><h2 className="text-section font-bold text-foreground">{heading}</h2>{children}</section>;
}

/** A square show tile: the art, the title and one grey line, like Apple's shelves. */
function ShowTile({ row, onOpen, rank }: { row: Row; onOpen: () => void; rank?: number }) {
  return <button type="button" onClick={onOpen} data-slot="podcast-show-tile" className="group flex w-36 shrink-0 flex-col gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-44">
    <PodcastArt src={row.thumbnail} title={row.title} className="w-full transition-opacity group-hover:opacity-90" />
    <span className="line-clamp-2 text-body font-semibold text-foreground">{rank ? `${rank}. ` : ""}{row.title}</span>
    {row.author || row.channel ? <span className="-mt-1.5 line-clamp-1 text-caption text-muted-foreground">{row.author || row.channel}</span> : null}
  </button>;
}

function TileShelf({ heading, rows, onOpen }: { heading: string; rows: readonly Row[]; onOpen: (row: Row) => void }) {
  if (!rows.length) return null;
  return <Shelf heading={heading}><div data-slot="podcast-tile-row" className="-mx-4 flex snap-x gap-4 overflow-x-auto overflow-y-hidden px-4 pb-2">{rows.map((row) => <ShowTile key={row.id} row={row} onOpen={() => onOpen(row)} />)}</div></Shelf>;
}

/** An Up Next card, like Apple's: the card takes the cover's own colour, the cover sits on top and fades into it, then one line of when (New, Resume), the title, a line of notes and a play pill. */
function UpNextEpisode({ row, onOpen }: { row: Row; onOpen: () => void }) {
  const host = useContext(MediaHostContext);
  const palette = useArtPalette(row.thumbnail ?? null);
  const play = () => { void host?.onPlay(row.id, row as unknown as Record<string, unknown>); };
  const tint = palette?.dominant ?? "var(--muted)";
  const deep = palette?.dark ?? "var(--card)";
  const progress = typeof row.progress === "number" && row.progress > 0 ? Math.min(1, row.progress) : 0;
  return <article data-slot="podcast-up-next" style={{ "--up-next-tint": tint, "--up-next-deep": deep } as CSSProperties} className="relative flex w-64 shrink-0 snap-start flex-col overflow-hidden rounded-2xl sm:w-80">
    <button type="button" aria-label={row.title} onClick={onOpen} className="flex flex-col text-start outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span data-slot="podcast-up-next-art" className="block aspect-square w-full overflow-hidden"><PodcastArt src={row.thumbnail} title={showNameOf(row)} className="size-full" /></span>
      <span className="-mt-10 flex flex-col gap-1 px-4 pb-2">
        <span className="line-clamp-1 text-caption font-semibold opacity-80">{row.meta}</span>
        <span className="line-clamp-2 text-section font-bold">{row.title}</span>
        {row.summary ? <span className="line-clamp-2 text-body opacity-90">{row.summary}</span> : null}
      </span>
    </button>
    <div className="flex items-center gap-2 px-4 pb-4 pt-1">
      <Button type="button" variant="secondary" size="sm" aria-label={`${t("Play")} ${row.title}`} onClick={play}>
        <PlayIcon aria-hidden="true" className="size-3 fill-current" />
        {progress > 0 ? <span aria-hidden="true" className="h-1 w-8 overflow-hidden rounded-full bg-foreground/25"><span data-slot="podcast-up-next-bar" className="block h-full bg-foreground" style={{ "--up-next-progress": progress } as CSSProperties} /></span> : null}
        {row.remaining ?? t("Play")}
      </Button>
    </div>
  </article>;
}

/** Home: Up Next cards and shelves of square show art. The newest episodes list comes from the schema page below. */
export function PodcastHome() {
  const open = useOpen();
  const latest = useRows("home-latest", "latest", {});
  const shows = useRows("home-shows", "shows", {});
  const top = useRows("home-top", "directory", { scope: "top" });
  const upNext = (latest.data ?? []).slice(0, 12);
  // CONTINUE-01: what was being listened to, with how far along, before anything new.
  const resume = useRows("home-continue", "continue", {});
  const continuing = (resume.data ?? []).slice(0, 12);
  return <>
    {continuing.length ? <Shelf heading={t("Continue Listening")}><div data-slot="podcast-tile-row" className="-mx-4 flex snap-x gap-4 overflow-x-auto overflow-y-hidden px-4 pb-2">{continuing.map((row) => <UpNextEpisode key={row.id} row={row} onOpen={() => open.episode(row)} />)}</div></Shelf> : null}
    {upNext.length ? <Shelf heading={t("Up Next")}><div data-slot="podcast-tile-row" className="-mx-4 flex snap-x gap-4 overflow-x-auto overflow-y-hidden px-4 pb-2">{upNext.map((row) => <UpNextEpisode key={row.id} row={row} onOpen={() => open.episode(row)} />)}</div></Shelf> : null}
    <TileShelf heading={t("Your Top Shows")} rows={(shows.data ?? []).slice(0, 20)} onOpen={open.show} />
    <TileShelf heading={t("Top Shows")} rows={(top.data ?? []).slice(0, 20)} onOpen={open.show} />
  </>;
}

/** A wide feature card: art filling the card, a small label and the title on top. */
function FeaturedShow({ row, label, onOpen }: { row: Row; label: string; onOpen: () => void }) {
  return <button type="button" onClick={onOpen} data-slot="podcast-feature" className="flex w-72 shrink-0 flex-col gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-96">
    <span className="text-caption font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
    <PodcastArt src={row.thumbnail} title={row.title} className="aspect-video w-full rounded-2xl" />
    <span className="line-clamp-1 text-body font-semibold text-foreground">{row.title}</span>
  </button>;
}

/** New: wide feature cards, numbered Top Shows in rows, and New Shows. The episode list below comes from the schema page. */
export function PodcastNew() {
  const open = useOpen();
  const top = useRows("new-top", "directory", { scope: "top" });
  const recommended = useRows("new-reco", "directory", { scope: "recommended" });
  const latest = useRows("new-latest", "latest", {});
  const ranked = (top.data ?? []).slice(0, 12);
  const features = (ranked.length ? ranked : (latest.data ?? []).filter((row) => row.thumbnail)).slice(0, 4);
  const featureLabel = ranked.length ? t("Featured Show") : t("New Episode");
  return <>
    {features.length ? <Shelf heading={t("Featured")}><div data-slot="podcast-tile-row" className="-mx-4 flex snap-x gap-4 overflow-x-auto overflow-y-hidden px-4 pb-2">{features.map((row) => <FeaturedShow key={row.id} row={row} label={featureLabel} onOpen={() => (ranked.length ? open.show(row) : open.episode(row))} />)}</div></Shelf> : null}
    {ranked.length ? <Shelf heading={t("Top Shows")}><ol className="grid grid-cols-1 gap-x-6 sm:grid-cols-2 lg:grid-cols-3">{ranked.map((row, index) => <li key={row.id} className="border-b border-border"><button type="button" onClick={() => open.show(row)} className="flex w-full items-center gap-3 py-2 text-start outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"><span className="w-6 text-center text-body font-semibold text-muted-foreground">{index + 1}</span><PodcastArt src={row.thumbnail} title={row.title} className="size-14 shrink-0 rounded-lg" /><span className="min-w-0 flex-1"><span className="block truncate text-body font-semibold text-foreground">{row.title}</span><span className="block truncate text-caption text-muted-foreground">{row.author}</span></span></button></li>)}</ol></Shelf> : null}
    <TileShelf heading={t("New Shows")} rows={(recommended.data ?? []).slice(0, 20)} onOpen={open.show} />
  </>;
}

function useQueryText(): string {
  const location = useLocation();
  const state = (location.state as { pageState?: { q?: unknown } } | null)?.pageState;
  return String(state?.q ?? new URLSearchParams(location.search).get("q") ?? "");
}

type SearchTab = "all" | "shows" | "episodes" | "categories" | "library";
const SEARCH_TABS: ReadonlyArray<{ id: SearchTab; label: string }> = [
  { id: "all", label: "All" }, { id: "shows", label: "Shows" }, { id: "episodes", label: "Episodes" }, { id: "categories", label: "Categories" }, { id: "library", label: "Library" },
];

/** Search: a big box under the title (the cursor is in it), tabs for All, Shows, Episodes, Categories and Library, the category cards while the box is empty, and results once there is text.
 * Episodes of shows you follow come first: they are the likeliest thing someone typing a title wants (SEARCH-EP-01). */
export function PodcastSearch() {
  const open = useOpen();
  const navigate = useNavigate();
  const host = useContext(MediaHostContext);
  const fromRoute = useQueryText();
  const [text, setText] = useState(fromRoute);
  const [tab, setTab] = useState<SearchTab>("all");
  const field = useRef<HTMLInputElement>(null);
  // SEARCH-FOCUS-01: opening Search puts the cursor in the box.
  useEffect(() => { field.current?.focus(); }, []);
  useEffect(() => setText(fromRoute), [fromRoute]);
  const [words, setWords] = useState(fromRoute.trim());
  useEffect(() => { const timer = setTimeout(() => setWords(text.trim()), 250); return () => clearTimeout(timer); }, [text]);
  const hasWords = words.length >= 2;
  const library = tab === "library";
  const wantShows = tab === "all" || tab === "shows" || library;
  const wantEpisodes = tab === "all" || tab === "episodes" || library;
  const wantCategories = tab === "all" || tab === "categories";
  const shows = useRows("search-shows", "directory", { q: words, query: words, scope: "search", shelf: "shows" }, hasWords && wantShows && !library);
  const mine = useRows("search-mine", "shows", {}, hasWords && library);
  const episodes = useRows("search-episodes", "directory", { q: words, query: words, scope: "search", shelf: "episodes" }, hasWords && wantEpisodes);
  const categories = useRows("search-categories", "directory", { q: words, query: words, scope: "search", shelf: "categories" }, hasWords && wantCategories);
  const lower = words.toLocaleLowerCase();
  const showRows = !wantShows ? [] : library ? (mine.data ?? []).filter((row) => `${row.title} ${row.channel ?? ""}`.toLocaleLowerCase().includes(lower)) : shows.data ?? [];
  const episodeRows = wantEpisodes ? episodes.data ?? [] : [];
  const categoryRows = wantCategories ? categories.data ?? [] : [];
  const done = (!wantShows || (library ? mine.isSuccess : shows.isSuccess)) && (!wantEpisodes || episodes.isSuccess) && (!wantCategories || categories.isSuccess);
  return <div className="flex flex-col gap-4">
    <div className="flex flex-col gap-3 px-4 pt-6">
      <h1 className="text-title font-bold text-foreground">{t("Search")}</h1>
      <Input ref={field} type="search" value={text} onChange={(event) => setText(event.target.value)} placeholder={t("Search podcasts")} aria-label={t("Search podcasts")} autoComplete="off" />
      <div role="group" aria-label={t("Search in")} className="flex flex-wrap gap-2" data-slot="podcast-search-tabs">
        {SEARCH_TABS.map((entry) => <Button key={entry.id} type="button" size="sm" variant={tab === entry.id ? "default" : "secondary"} aria-pressed={tab === entry.id} onClick={() => setTab(entry.id)}>{t(entry.label)}</Button>)}
      </div>
    </div>
    {!hasWords ? <PodcastCategoriesPage /> : <>
      {episodeRows.length ? <Shelf heading={t("Episodes")}><ul className="flex flex-col">{episodeRows.map((row) => <EpisodeRow key={row.id} title={row.title} meta={row.author} summary={row.summary} art={row.thumbnail ?? undefined} onSelect={() => (row.remote ? open.show(row) : open.episode(row))} onPlay={row.remote ? () => open.show(row) : () => { void host?.onPlay(row.id, row as unknown as Record<string, unknown>); }} />)}</ul></Shelf> : null}
      <TileShelf heading={t("Shows")} rows={showRows} onOpen={open.show} />
      {categoryRows.length ? <Shelf heading={t("Categories")}><div className="flex flex-wrap gap-2">{categoryRows.map((row) => <Button key={row.id} type="button" size="sm" variant="secondary" onClick={() => navigate("/apps/podcasts/search", { state: { pageState: { genre: row.id, category: row.title } } })}>{row.title}</Button>)}</div></Shelf> : null}
      {done && !showRows.length && !episodeRows.length && !categoryRows.length ? <EmptyState icon="search" text={t("No shows or episodes match. Check the spelling, or add a feed address with New show.")} actionLabel={t("New show")} onAction={() => navigate("/apps/podcasts/new-show")} /> : null}
    </>}
  </div>;
}
