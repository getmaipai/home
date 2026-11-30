import { i18n } from "@lingui/core";
// The phone menu drawer draws no All apps button and no Synths entry: the kit's rail shows the All apps button from
// wide screens up, and Synths is a core page, not a package app. The shell adds both here, through the drawer's own
// `mobileSections` slot, so a phone reaches every app the desktop rail's grid button opens.
import { Link } from "react-router-dom";
import { getIcon } from "@maipai/ui/src/icons";
import { ALL_APPS_PATH } from "@/shell/allAppsPath";
import { filterApps, type AppEntry } from "@/shell/appCatalog";
import type { SearchGroup } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderSearch";
import { api } from "@/lib/api";
import { STATUS_LEVEL_TONE, STATUS_TONE_BG } from "@maipai/ui/src/ui/status-colors";
import { UPDATES_PATH } from "@/shell/usePendingUpdates";

const entries = () => [
  { to: ALL_APPS_PATH, label: i18n._({ id: "All apps", message: "All apps" }), icon: "layout-grid" },
  { to: "/companions", label: i18n._({ id: "Synths", message: "Synths" }), icon: "bot" },
] as const;

/** The phone drawer's "Update available" row, drawn first while a Home or Stack release waits (the desktop rail has the same entry). */
export function PhoneUpdatesLink({ label, title }: { label: string; title: string }) {
  const Icon = getIcon("refresh-cw");
  return <Link to={UPDATES_PATH} title={title} className="relative mb-2 flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-foreground hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"><Icon aria-hidden className="size-5" /><span>{label}</span><span aria-hidden data-slot="update-mark" className={`ml-auto size-2 rounded-full ${STATUS_TONE_BG[STATUS_LEVEL_TONE.degraded]}`} /></Link>;
}

export function PhoneMenuLinks() {
  return <nav aria-label={i18n._({ id: "More", message: "More" })} className="flex flex-col gap-1">
    {entries().map((entry) => {
      const Icon = getIcon(entry.icon);
      return <Link key={entry.to} to={entry.to} className="relative flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-foreground hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"><Icon aria-hidden className="size-5" /><span>{entry.label}</span></Link>;
    })}
  </nav>;
}

/** The header search's Apps group for the core pages (Synths, Memories, Settings, ...). The hub's own search answers
 * for installed package apps, whose routes start /apps/, so those are left out here to avoid listing them twice. */
export function coreAppsGroup(query: string, apps: readonly AppEntry[]): SearchGroup | null {
  const results = filterApps(apps.filter((app) => !app.to.startsWith("/apps/")), query)
    .map((app) => ({ kind: "app", id: `core-app:${app.to}`, title: app.label, subtitle: app.description, href: app.to }));
  return results.length ? { kind: "app", heading: i18n._({ id: "Apps", message: "Apps" }), results } : null;
}

/** One search for the header: the core apps first, then whatever the hub finds. A hub that cannot answer still leaves the apps.
 * With `incognito` on, stored chats and memories are dropped because Incognito never surfaces history. */
export async function searchWithCoreApps(query: string, apps: readonly AppEntry[], incognito = false): Promise<SearchGroup[]> {
  const core = coreAppsGroup(query, apps);
  const rawHub = await api.search(query).catch(() => [] as SearchGroup[]);
  // Incognito hides history: drop the hub's conversation and memory groups entirely.
  const hub = incognito ? rawHub.filter((group) => group.kind !== "conversation" && group.kind !== "memory") : rawHub;
  return core ? [core, ...hub.filter((group) => group.kind !== "app" || group.results.some((r) => r.href.startsWith("/apps/")))] : hub;
}
