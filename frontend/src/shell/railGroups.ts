import type { AppEntry } from "@/shell/appCatalog";

export const RAIL_GROUP_BY_APP_ID: Readonly<Record<string, string>> = {
  "/": "main",
  "/chat": "main",
  "/media": "main",
  "/files": "main",
  "/people": "main",
  "/companions": "household",
  "/house": "household",
  "/memory": "personal",
  "/settings": "tools",
  "/reminders": "tools",
  "/clock": "tools",
  "/notes": "personal",
  "/family-calendar": "household",
  "/activity": "tools",
  "/browser": "tools",
};

export const RAIL_GROUPS: ReadonlyArray<{ id: string; label?: string }> = [
  { id: "main" },
  { id: "personal" },
  { id: "household" },
  { id: "tools", label: "Pinned" },
] as const;

// Path matching is centralized so newly available package apps are grouped
// without a second copy of their catalog entries.
export function railGroupForApp(to: string): string {
  if (RAIL_GROUP_BY_APP_ID[to]) return RAIL_GROUP_BY_APP_ID[to]!;
  if (["/", "/chat", "/media", "/files", "/people", "/apps/code"].includes(to)) return "main";
  if (/^\/apps\/(audio|video|image|elements|pictures|voice|songs)(\/|$)/.test(to)) return "create";
  return "tools";
}

/** Kept as an export for callers; no app is forced into the rail. */
export const ALWAYS_IN_RAIL: ReadonlySet<string> = new Set();

export function railItemsForCatalog(apps: readonly AppEntry[], pinned: readonly string[] = [], extra: ReadonlyArray<{ id: string; label: string; icon: string; href: string; group: string }> = []) {
  const core = [
    { id: "/chat", label: "Chat", icon: "message-circle", href: "/chat", group: "main" },
    { id: "/media", label: "Media", icon: "cast", href: "/media", group: "main" },
    { id: "/files", label: "Library", icon: "folder", href: "/files", group: "main" },
    { id: "/people", label: "Family", icon: "users", href: "/people", group: "main" },
  ];
  const coreRoutes = new Set(["/chat", "/media", "/files", "/people"]);
  const pinnedSet = new Set(pinned);
  const extraRoutes = new Set(extra.map((item) => item.href));
  // Fixed shell destinations stay in the grouped list. Every app appears
  // there only when selected; defaults are supplied by usePinnedApps.
  // Every pin is drawn, in the order the person pinned it (the rail scrolls); a limit here once dropped a seventh pin
  // without a word, and the app then showed as unpinned.
  const pinnedApps = [...pinnedSet].flatMap((to) => apps.filter((app) => app.to === to && !coreRoutes.has(app.to) && !extraRoutes.has(app.to)));
  return [...extra, ...core, ...pinnedApps.map((app) => ({ id: app.to, label: app.label, icon: app.icon, href: app.to, group: "tools" }))];
}

export function railPinnedRoutes(items: ReturnType<typeof railItemsForCatalog>): string[] {
  return items.filter((item) => item.group === "tools" && item.href.startsWith("/apps/")).map((item) => item.href);
}

export const AUTO_COLLAPSE_PREFIXES = ["/chat", "/settings", "/files", "/media", "/apps/audio", "/apps/video", "/apps/podcasts", "/apps/image", "/apps/elements", "/apps/code"] as const;

export function routeAutoCollapses(pathname: string): boolean {
  return AUTO_COLLAPSE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** Pages that fold the menu by themselves keep it folded unless the person opened it there (their click wins until they leave such pages). */
export function railAutoCollapseActive(pathname: string, userExpanded: boolean): boolean {
  return routeAutoCollapses(pathname) && !userExpanded;
}
