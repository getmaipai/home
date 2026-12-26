import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { Chip } from "@maipai/ui/src/primitives/Chip";
import { getIcon } from "@maipai/ui/src/icons";
import { api, type Roster } from "@/lib/api";
import { isGuestRole } from "@/lib/audience";
import { useAppCatalog } from "@/shell/useAppCatalog";
import { isPinnableApp } from "@/shell/appCatalog";
import { usePinnedApps } from "@/shell/usePinnedApps";
import { useTabItem } from "@/shell/tabIdentity";
import { PageHeading } from "@/shell/PageHeading";
import { STATUS_LEVEL_TONE, STATUS_TONE_BG } from "@maipai/ui/src/ui/status-colors";
import { ACTIVITY_PATH, activityItemStatus, useActivityDot } from "@/shell/activity";

/** APPS-DIRECTORY-01 / PRO-LOOK-APPS-01: the launcher presents the same
 * ui.pinned_apps setting as the rail, with a favorites shelf and an A to Z grid. */
export function AllAppsPage({ person }: { person: Roster }) {
  useTabItem("All apps");
  const catalog = useAppCatalog();
  const { pinned, togglePin, movePin, isLoading, isSaving } = usePinnedApps(person.id);
  const navigate = useNavigate();
  // DENO-NOTICE-01: apps that are off until Deno is installed say so here instead of vanishing.
  const offApps = useQuery({ queryKey: ["apps", "off"], queryFn: api.appsOff, retry: false });
  const offNotice = typeof offApps.data?.notice === "string" ? offApps.data.notice : null;
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { searchRef.current?.focus(); }, []);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(i18n._({ id: "All", message: "All" }));
  const [editing, setEditing] = useState(false);
  // ACTIVITY-PAGE-01: the Activity entry carries the same quiet dot here as in the rail and the drawer (no number).
  const activityStatus = activityItemStatus(useActivityDot(!isGuestRole(person.role)));
  const apps = useMemo(() => catalog.filter((entry) => !(entry.to === "/memory" && isGuestRole(person.role))).map((entry) => ({
    id: entry.to,
    name: entry.label,
    to: entry.to,
    icon: entry.icon,
    description: entry.description,
    category: entry.category,
    keywords: entry.keywords,
    favorite: isPinnableApp(entry.to) && pinned.includes(entry.to),
    builtIn: !isPinnableApp(entry.to),
  })), [catalog, pinned, person.role]);
  const categories = useMemo(() => [i18n._({ id: "All", message: "All" }), ...new Set(apps.map((app) => app.category).sort((a, b) => a.localeCompare(b)))], [apps]);
  const filtered = useMemo(() => apps.filter((app) =>
    (category === i18n._({ id: "All", message: "All" }) || app.category === category) &&
    `${app.name} ${app.description} ${app.category} ${app.keywords.join(" ")}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  ).sort((a, b) => a.name.localeCompare(b.name)), [apps, category, query]);
  const favorites = useMemo(() => {
    const byRoute = new Map(apps.map((app) => [app.to, app]));
    return [...new Set(pinned)].flatMap((to) => { const app = byRoute.get(to); return app?.favorite ? [app] : []; });
  }, [apps, pinned]);

  const starLabel = (app: (typeof apps)[number]) => app.favorite
    ? i18n._({ id: "Remove {name} from favorites", message: "Remove {name} from favorites", values: { name: app.name } })
    : i18n._({ id: "Add {name} to favorites", message: "Add {name} to favorites", values: { name: app.name } });
  const cell = (app: (typeof apps)[number]) => {
    const Icon = getIcon(app.icon);
    const Star = getIcon("star");
    const Up = getIcon("arrow-up");
    const Down = getIcon("arrow-down");
    const reorder = editing && app.favorite;
    return <li key={app.id} data-slot="app-launcher-cell" className="relative flex min-w-0 flex-col items-center">
      <Button type="button" variant="ghost" height="auto" width="full" data-launch="" aria-label={app.to === ACTIVITY_PATH && activityStatus ? `${app.name}: ${activityStatus.ariaLabel}` : app.name} onClick={() => navigate(app.to)}>
        <span className="flex min-w-0 flex-col items-center gap-2 py-1">
          <span data-slot="app-launcher-tile" className="relative grid size-14 place-items-center rounded-2xl bg-muted text-foreground"><Icon aria-hidden />{app.to === ACTIVITY_PATH && activityStatus ? <span aria-hidden data-slot="app-status-mark" data-status-level={activityStatus.level} className={`absolute right-1 top-1 size-2 rounded-full ${STATUS_TONE_BG[STATUS_LEVEL_TONE[activityStatus.level]]}`} /> : null}</span>
          <span className="line-clamp-2 w-full text-center text-supporting font-medium">{app.name}</span>
        </span>
      </Button>
      {app.builtIn ? null : <>
        <span className="absolute right-0 top-0"><Button type="button" variant="ghost" size="icon-sm" aria-label={starLabel(app)} aria-pressed={app.favorite} disabled={isLoading || isSaving} onClick={() => togglePin(app.to)}>
          <Star aria-hidden fill={app.favorite ? "currentColor" : "none"} />
        </Button></span>
        {reorder ? <span className="flex items-center">
          <Button type="button" variant="ghost" size="icon-sm" aria-label={i18n._({ id: "Move {name} up", message: "Move {name} up", values: { name: app.name } })} disabled={isLoading || isSaving || pinned.indexOf(app.to) === 0} onClick={() => movePin(app.to, -1)}><Up aria-hidden /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={i18n._({ id: "Move {name} down", message: "Move {name} down", values: { name: app.name } })} disabled={isLoading || isSaving || pinned.indexOf(app.to) === pinned.length - 1} onClick={() => movePin(app.to, 1)}><Down aria-hidden /></Button>
        </span> : null}
      </>}
    </li>;
  };
  const grid = (items: typeof apps, label: string) => <ul data-layout="grid" aria-label={label} className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-8 gap-x-2 gap-y-3">{items.map(cell)}</ul>;
  function onGridKeyDown(event: KeyboardEvent<HTMLElement>) {
    const grid = event.currentTarget.querySelector('[data-layout="grid"]');
    const tiles = [...(grid?.querySelectorAll<HTMLButtonElement>("button[data-launch]") ?? [])];
    const current = event.target as HTMLElement;
    const index = tiles.indexOf(current.closest("button") as HTMLButtonElement);
    const focus = (next: number) => { if (tiles[next]) { event.preventDefault(); tiles[next]!.focus(); } };
    if (event.target === searchRef.current && event.key === "ArrowDown") focus(0);
    else if (event.target === searchRef.current && event.key === "Enter" && query.trim() && filtered.length === 1) { event.preventDefault(); navigate(filtered[0]!.to); }
    else if (index >= 0 && event.key === "ArrowRight") focus(index + 1);
    else if (index > 0 && event.key === "ArrowLeft") focus(index - 1);
    else if (index >= 0 && event.key === "Home") focus(0);
    else if (index >= 0 && event.key === "End") focus(tiles.length - 1);
    else if (index >= 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const from = tiles[index]!.getBoundingClientRect();
      const candidates = tiles.map((tile, i) => ({ tile, i, rect: tile.getBoundingClientRect() })).filter(({ rect }) => event.key === "ArrowDown" ? rect.top > from.top + from.height / 2 : rect.bottom < from.bottom - from.height / 2);
      candidates.sort((a, b) => Math.abs(a.rect.top - from.top) - Math.abs(b.rect.top - from.top) || Math.abs(a.rect.left - from.left) - Math.abs(b.rect.left - from.left));
      if (candidates[0]) focus(candidates[0].i);
    } else if (index < 0 && (event.key === "ArrowUp" || event.key === "ArrowLeft") && event.target instanceof HTMLElement && event.target.closest('[data-layout="grid"]')) {
      event.preventDefault(); searchRef.current?.focus();
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="all-apps-launcher">
      <h1 className="sr-only">{i18n._({ id: "All apps", message: "All apps" })}</h1>
      <div className="max-w-2xl">
        <Input ref={searchRef} type="search" shape="pill" fill="surface" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
          if (event.key === "Escape" && query) { event.preventDefault(); setQuery(""); }
          if (event.key === "ArrowDown") { event.preventDefault(); searchRef.current?.closest('[data-testid="all-apps-launcher"]')?.querySelector<HTMLButtonElement>('[data-layout="grid"] button[data-launch]')?.focus(); }
          if (event.key === "Enter" && query.trim() && filtered.length === 1) { event.preventDefault(); navigate(filtered[0]!.to); }
        }} placeholder={i18n._({ id: "Search apps", message: "Search apps" })} aria-label={i18n._({ id: "Search apps", message: "Search apps" })} autoComplete="off" />
      </div>
      <nav aria-label={i18n._({ id: "App categories", message: "App categories" })} className="flex flex-nowrap gap-2 overflow-x-auto overflow-y-hidden no-scrollbar">
        {categories.map((item) => <Chip key={item} tone="surface" selectedTone="inverse" size="strip" selected={category === item} onClick={() => setCategory(item)}>{item}</Chip>)}
      </nav>
      <section aria-label={i18n._({ id: "Favorites", message: "Favorites" })} className="flex min-w-0 flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <PageHeading eyebrow={i18n._({ id: "Your apps", message: "Your apps" })}>{i18n._({ id: "Favorites", message: "Favorites" })}</PageHeading>
          <Button type="button" variant="quiet-link" size="sm" aria-pressed={editing} onClick={() => setEditing((value) => !value)}>{editing ? i18n._({ id: "Done", message: "Done" }) : i18n._({ id: "Edit", message: "Edit" })}</Button>
        </div>
        {favorites.length ? grid(favorites, i18n._({ id: "Favorite apps", message: "Favorite apps" })) : <p className="text-supporting text-muted-foreground">{i18n._({ id: "Star an app to keep it here.", message: "Star an app to keep it here." })}</p>}
      </section>
      <div role="presentation" onKeyDown={onGridKeyDown}>
      <section aria-label={i18n._({ id: "All apps", message: "All apps" })} className="flex min-w-0 flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
        <PageHeading eyebrow={i18n._({ id: "Your apps", message: "Your apps" })}>{i18n._({ id: "All apps", message: "All apps" })}</PageHeading>
          <span className="text-supporting text-muted-foreground">{i18n._({ id: "A to Z", message: "A to Z" })}</span>
        </div>
        {filtered.length ? grid(filtered, i18n._({ id: "All apps", message: "All apps" })) : <p className="text-supporting text-muted-foreground" role="status">{i18n._({ id: "No apps match your search.", message: "No apps match your search." })}</p>}
      </section>
      {offNotice ? <p role="status" aria-label={i18n._({ id: "Apps that are off", message: "Apps that are off" })} className="text-supporting text-muted-foreground">{offNotice}</p> : null}
      </div>
    </div>
  );
}
