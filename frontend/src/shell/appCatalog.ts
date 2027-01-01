import { NAV_ENTRIES, type NavEntry } from "./nav";
import type { AppRow } from "@/lib/api";

export interface AppEntry extends NavEntry {
  description: string;
  category: string;
  keywords: string[];
}

// Only registered, launchable routes belong here. Package apps can join
// this catalog when their frontend routes are registered.
export const APP_CATALOG: readonly AppEntry[] = [
  // Conversations is not a destination of its own (owner ruling,
  // "Navigation, corrected," 2026-09-20) - it's Chat's own thread list,
  // so it has no separate catalog entry to pin or search for anymore.
  { to: "/chat", icon: "message-circle", label: "Chat", description: "Ask, think, and talk things through.", category: "Everyday", keywords: ["assistant", "ai", "talk", "conversations", "history"] },
  // No NAV_ENTRIES counterpart anymore (owner ruling, "Navigation,
  // corrected," 2026-09-20 - Memories moved to a person's own profile,
  // off the rail): `/memory` still works, `MemoriesRedirect` sends it
  // to the signed-in person's own Memories tab, so this stays a real,
  // working catalog entry, just a standalone one now - the trailing
  // `.map(...NAV_ENTRIES.find(...))` below finds nothing for it and
  // leaves these fields exactly as written here, a code review's own
  // finding worth a comment so a future rename of "Memories" in
  // nav.ts doesn't wonder why this entry never follows it.
  { to: "/memory", icon: "brain", label: "Memories", description: "The details you want MaiPai to remember.", category: "Personal", keywords: ["remember", "saved", "memory"] },
  { to: "/companions", icon: "bot", label: "Synths", description: "Meet your household's synths and pick who is your companion.", category: "Personal", keywords: ["companions", "personality", "persona", "voice", "character", "sprout", "nova", "riff"] },
  { to: "/people", icon: "users", label: "Family", description: "Everyone who shares your home.", category: "Personal", keywords: ["family", "household"] },
  { to: "/reminders", icon: "layout-list", label: "Reminders", description: "Alarms, timers and things to remember.", category: "Everyday", keywords: ["alarm", "timer", "to do", "list", "remind"] },
  // ACTIVITY-PAGE-01: the viewer's own jobs and status messages across apps (RULES.md S6, the Activity row). A guest has no entry.
  { to: "/activity", icon: "activity", label: "Activity", description: "What is being made, what finished and what needs a look.", category: "Everyday", keywords: ["jobs", "progress", "making", "status", "finished", "videos", "pictures", "songs", "history"] },
  // SHB-24: the House page had a route and a page but no entry here, so it could not be found in All apps, searched or pinned to the menu.
  { to: "/house", icon: "house", label: "House", description: "Lights, switches, locks and cameras from Home Assistant.", category: "Everyday", keywords: ["smart home", "home assistant", "lights", "switches", "locks", "cameras", "devices", "rooms", "thermostat"] },
  // MONEY-02: the person's own budgets.
  { to: "/money", icon: "layout-list", label: "Money", description: "Your monthly budgets, kept on your hub.", category: "Everyday", keywords: ["budget", "budgets", "spending", "expense"] },
  // CAL-SCREEN-01: the person's own linked calendar.
  { to: "/calendar", icon: "calendar", label: "Calendar", description: "Your coming events, from the calendar you linked.", category: "Everyday", keywords: ["agenda", "events", "appointments", "schedule", "today", "week"] },
  { to: "/scheduled", icon: "calendar", label: "Scheduled", description: "Everything set to run later: schedules, watches, routines and reminders.", category: "Everyday", keywords: ["schedule", "routine", "watch", "repeat", "automation"] },
  // HOME-11: household mini apps that keep data (a chore chart, a habit tracker).
  { to: "/trackers", icon: "layout-list", label: "Trackers", description: "Keep a chore chart, a habit tracker or any small table, for the household or just you.", category: "Everyday", keywords: ["chore", "chart", "habit", "table", "tracker", "list", "chores"] },
  // HOME-09: goals with a guided review and a daily practice.
  { to: "/goals", icon: "trophy", label: "Goals", description: "Keep a goal and why it matters, review it with a guide, and mark a daily practice.", category: "Everyday", keywords: ["goal", "goals", "habit", "practice", "streak", "review", "resolution"] },
  // HOME-08: the adults' notes (Routes hides the entry and the page for everyone else).
  { to: "/notes", icon: "square-pen", label: "Notes", description: "Write, search and keep your notes, privately on your hub.", category: "Everyday", keywords: ["notes", "write", "markdown", "journal", "checklist", "capture", "wiki"] },
  // FAMILY-CAL-01: when family members are free (Routes hides it for anyone the calendar is not offered to).
  { to: "/family-calendar", icon: "calendar", label: "Family calendar", description: "See when family members who share are free.", category: "Everyday", keywords: ["calendar", "free", "busy", "schedule", "family", "availability", "meet"] },
  { to: "/clock", icon: "clock", label: "Clock", description: "The time, alarms and timers.", category: "Everyday", keywords: ["time", "alarm", "timer", "stopwatch"] },
  { to: "/wikipedia", icon: "book", label: "Wikipedia", description: "Read Wikipedia from your own library, no internet needed.", category: "Everyday", keywords: ["encyclopedia", "articles", "reference", "look up", "learn", "kiwix"] },
  // HOME-BROWSER-04: the hosted browser as an app (owner and admin only: Routes hides it for everyone else, the hub gate is unchanged).
  { to: "/browser", icon: "globe", label: "Browser", description: "A private browser that runs on your hub. Watch it, or take over to sign in.", category: "Everyday", keywords: ["web", "internet", "hosted browser", "sign in", "website", "chromium"] },
  { to: "/privacy", icon: "shield-check", label: "Privacy", description: "Understand and control what you share.", category: "System", keywords: ["data", "security"] },
  { to: "/settings", icon: "settings", label: "Settings", description: "Make MaiPai feel like yours.", category: "System", keywords: ["preferences", "voice", "models"] },
].map((app) => ({ ...app, ...NAV_ENTRIES.find((entry) => entry.to === app.to) }));

export function filterApps(apps: readonly AppEntry[], query: string, category = "All apps", favorites?: readonly string[]): AppEntry[] {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return apps.filter((app) => (category === "All apps" || (category === "Favorites" ? favorites?.includes(app.to) : app.category === category)) &&
    words.every((word) => `${app.label} ${app.description} ${app.keywords.join(" ")}`.toLocaleLowerCase().includes(word)));
}

/** `apps` defaults to the static core list; the shell passes the merged list from `useAppCatalog`. A pinned
 * route with no entry (an uninstalled, disabled or role-hidden package app) is skipped here and stays in the
 * stored list, so a reinstall brings the pin back. */
export function favoriteApps(pinned: readonly string[], apps: readonly AppEntry[] = APP_CATALOG): AppEntry[] {
  return [...new Set(pinned)].flatMap((to) => { const app = apps.find((entry) => entry.to === to); return app ? [app] : []; });
}

/** One `GET /api/apps` row as a catalog entry. */
export function appEntryFromRow(row: AppRow): AppEntry {
  return { to: row.to, icon: row.icon, label: row.label, description: row.description, category: row.category, keywords: row.keywords };
}

/** The core apps plus the package apps the hub lists for this person. While Incognito is on, an app whose
 * manifest says `incognito: "blocked"` is left out (the hub cannot see the browser's Incognito state). */
export function mergeAppCatalog(rows: readonly AppRow[] | undefined, incognito: boolean): AppEntry[] {
  const packageApps = (rows ?? []).filter((row) => !(incognito && row.incognito === "blocked")).map(appEntryFromRow);
  const known = new Set(APP_CATALOG.map((app) => app.to));
  return [...APP_CATALOG, ...packageApps.filter((app) => !known.has(app.to))];
}

/** LEFTNAV-APPS-01: the routes a person who has never chosen their own pins starts with: every app whose manifest
 * says `pinned_by_default`, lowest `pin_order` first, then by name. The hub already left out the apps this person may
 * not open; the Incognito filter is `mergeAppCatalog`'s. */
export function defaultPinnedRoutes(rows: readonly AppRow[] | undefined): string[] {
  return [...DEFAULT_BUILTIN_PINS, ...(rows ?? [])
    .filter((row) => row.pinned_by_default)
    .sort((a, b) => (a.pin_order ?? 100) - (b.pin_order ?? 100) || a.label.localeCompare(b.label))
    .map((row) => row.to)];
}

/** An older release defaulted these apps onto the rail. Treat that untouched saved snapshot like a first visit. */
export const LEGACY_DEFAULT_PIN_ROUTES: readonly string[] = [
  "/apps/wikipedia", "/apps/browser", "/apps/books", "/apps/news", "/apps/podcasts",
  "/apps/shows", "/apps/weather", "/apps/audio", "/apps/image", "/apps/video",
];

export function effectivePinnedRoutes(saved: readonly string[], defaults: readonly string[] = DEFAULT_BUILTIN_PINS): readonly string[] {
  const normalized = (routes: readonly string[]) => [...new Set(routes)].sort();
  return JSON.stringify(normalized(saved)) === JSON.stringify(normalized(["/activity", ...LEGACY_DEFAULT_PIN_ROUTES]))
    ? defaults
    : saved;
}

/** The rail's fixed places are Home, Search, Chat, Media, Library and Family (Jesse, 2026-10-30). Every other app is the person's to
 * star, built-in or package: these built-ins are pinnable, and only Activity starts pinned (the menu is kept short; Reminders and Clock are under All apps) until the person chooses. */
export const PINNABLE_BUILTIN_ROUTES: readonly string[] = ["/reminders", "/clock", "/wikipedia", "/activity", "/scheduled", "/browser", "/memory", "/house"];
export const DEFAULT_BUILTIN_PINS: readonly string[] = ["/activity"];
export const isPinnableApp = (to: string): boolean => to.startsWith("/apps/") || PINNABLE_BUILTIN_ROUTES.includes(to);

/** The package apps for the left rail and its launcher: pinned ones first in pin order, then the rest by name. The core
 * destinations (Home, Search, Chat, Media, Library, Family) are the rail's own, so a pinned core route is not repeated here. */
export function railApps(apps: readonly AppEntry[], pinned: readonly string[]): Array<{ name: string; url: string; icon: string; description: string; pinned: boolean }> {
  const packageApps = apps.filter((app) => isPinnableApp(app.to));
  const order = [...new Set(pinned)];
  const pinnedApps = order.flatMap((to) => packageApps.filter((app) => app.to === to));
  const rest = packageApps.filter((app) => !order.includes(app.to)).sort((a, b) => a.label.localeCompare(b.label));
  return [...pinnedApps.map((app) => ({ app, pinned: true })), ...rest.map((app) => ({ app, pinned: false }))]
    .map(({ app, pinned: isPinned }) => ({ name: app.label, url: app.to, icon: app.icon, description: app.description, pinned: isPinned }));
}
