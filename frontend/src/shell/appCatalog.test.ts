import { expect, test } from "bun:test";
import { APP_CATALOG, defaultPinnedRoutes, effectivePinnedRoutes, favoriteApps, filterApps, mergeAppCatalog, railApps } from "./appCatalog";

test("app search matches intent and multiple words", () => {
  expect(filterApps(APP_CATALOG, "saved").map((app) => app.to)).toEqual(["/memory"]);
  expect(filterApps(APP_CATALOG, "ai talk").map((app) => app.to)).toEqual(["/chat"]);
  expect(filterApps(APP_CATALOG, "missing")).toHaveLength(0);
});
test("favorites preserve personal order and ignore removed apps", () => {
  expect(favoriteApps(["/memory", "/missing", "/chat", "/memory"]).map((app) => app.to)).toEqual(["/memory", "/chat"]);
  expect(filterApps(APP_CATALOG, "", "Favorites", ["/chat"])).toHaveLength(1);
});
test("catalog filtering scales without capping the library", () => {
  const apps = Array.from({ length: 300 }, (_, i) => ({ ...APP_CATALOG[0]!, to: `/app/${i}`, label: `App ${i}` }));
  expect(filterApps(apps, "")).toHaveLength(300);
  expect(filterApps(apps, "App 299").map((app) => app.to)).toEqual(["/app/299"]);
});

// APP-KIND-04: package apps join the core list; a pin to an app that is gone stays in the stored list.
const packageApp = { package: "demo", page: "index" as const, label: "Demo weather", icon: "cloud-sun", description: "A fixture app.", category: "Utilities", keywords: ["forecast"], sections: [], to: "/apps/demo", incognito: "unaffected" as const };
test("package apps merge into the catalog, searchable by name and keyword, and pin like any app", () => {
  const apps = mergeAppCatalog([packageApp], false);
  expect(apps.map((app) => app.to)).toEqual([...APP_CATALOG.map((app) => app.to), "/apps/demo"]);
  expect(filterApps(apps, "forecast").map((app) => app.to)).toEqual(["/apps/demo"]);
  expect(filterApps(apps, "demo weather").map((app) => app.to)).toEqual(["/apps/demo"]);
  expect(favoriteApps(["/apps/demo", "/chat"], apps).map((app) => app.to)).toEqual(["/apps/demo", "/chat"]);
});
test("a package app that is gone (uninstalled, disabled, hidden) is left out of favorites but nothing rewrites the stored pins", () => {
  const pinned = ["/apps/demo", "/chat"];
  expect(favoriteApps(pinned, mergeAppCatalog([], false)).map((app) => app.to)).toEqual(["/chat"]);
  expect(pinned).toEqual(["/apps/demo", "/chat"]);
});
test("an app whose manifest blocks Incognito is hidden while Incognito is on, and a package cannot shadow a core route", () => {
  const blocked = { ...packageApp, incognito: "blocked" as const };
  expect(mergeAppCatalog([blocked], true).some((app) => app.to === "/apps/demo")).toBe(false);
  expect(mergeAppCatalog([blocked], false).some((app) => app.to === "/apps/demo")).toBe(true);
  expect(mergeAppCatalog([{ ...packageApp, to: "/chat" }], false).filter((app) => app.to === "/chat")).toHaveLength(1);
});

// LEFTNAV-APPS-01: default pins from manifests, and the package apps the rail and its launcher list.
const weatherApp = { ...packageApp, package: "weather", label: "Weather", to: "/apps/weather", pinned_by_default: true, pin_order: 10 };
const notesApp = { ...packageApp, package: "notes", label: "Notes", icon: "calendar", to: "/apps/notes" };
const clockApp = { ...packageApp, package: "clock", label: "Clock", to: "/apps/clock", pinned_by_default: true, pin_order: 5 };
test("default pins are the apps that ask for one, lowest pin_order first, then by name", () => {
  expect(defaultPinnedRoutes([notesApp, weatherApp, clockApp])).toEqual(["/activity", "/apps/clock", "/apps/weather"]);
  expect(defaultPinnedRoutes([notesApp])).toEqual(["/activity"]);
  expect(defaultPinnedRoutes(undefined)).toEqual(["/activity"]);
});
test("the untouched legacy rail defaults behave like current defaults without changing saved pins", () => {
  const legacy = ["/activity", "/apps/wikipedia", "/apps/browser", "/apps/books", "/apps/news", "/apps/podcasts", "/apps/shows", "/apps/weather", "/apps/audio", "/apps/image", "/apps/video"];
  expect(effectivePinnedRoutes(legacy)).toEqual(["/activity"]);
  expect(effectivePinnedRoutes(legacy, ["/activity", "/apps/new-default"])).toEqual(["/activity", "/apps/new-default"]);
  expect(legacy).toHaveLength(11);
  expect(effectivePinnedRoutes(["/apps/wikipedia", "/activity"])).toEqual(["/apps/wikipedia", "/activity"]);
});
test("the rail lists package apps and the starrable built-ins, pinned first in pin order, then the rest by name; a pinned fixed route is not repeated", () => {
  const apps = mergeAppCatalog([weatherApp, notesApp, clockApp], false);
  const list = railApps(apps, ["/chat", "/apps/weather"]);
  expect(list.map((app) => [app.url, app.pinned])).toEqual([["/apps/weather", true], ["/activity", false], ["/browser", false], ["/clock", false], ["/apps/clock", false], ["/house", false], ["/memory", false], ["/apps/notes", false], ["/reminders", false], ["/scheduled", false], ["/wikipedia", false]]);
  expect(list[0]).toMatchObject({ name: "Weather", icon: "cloud-sun" });
});
test("an Incognito-blocked app is in neither the rail nor the launcher while Incognito is on", () => {
  const blocked = { ...weatherApp, incognito: "blocked" as const };
  expect(railApps(mergeAppCatalog([blocked, notesApp], true), ["/apps/weather"]).map((app) => app.url)).toEqual(["/activity", "/browser", "/clock", "/house", "/memory", "/apps/notes", "/reminders", "/scheduled", "/wikipedia"]);
  expect(railApps(mergeAppCatalog([blocked, notesApp], false), ["/apps/weather"]).map((app) => app.url)).toEqual(["/apps/weather", "/activity", "/browser", "/clock", "/house", "/memory", "/apps/notes", "/reminders", "/scheduled", "/wikipedia"]);
});

// ACTIVITY-PAGE-01: the Activity entry is a core, starrable app that starts pinned.
test("Activity is in the catalog, searchable, pinned by default and in the rail's starrable list", () => {
  expect(APP_CATALOG.find((app) => app.to === "/activity")).toMatchObject({ label: "Activity", icon: "activity" });
  expect(filterApps(APP_CATALOG, "progress").map((app) => app.to)).toEqual(["/activity"]);
  expect(defaultPinnedRoutes(undefined)).toContain("/activity");
  expect(railApps(mergeAppCatalog([], false), []).map((app) => app.url)).toContain("/activity");
});

// SHB-24: the owner could not find the House page in the menu; it had a route but no catalog entry.
test("SHB-24: House is in the app catalog, found by smart home words, and can be pinned", async () => {
  const { PINNABLE_BUILTIN_ROUTES } = await import("./appCatalog");
  expect(APP_CATALOG.filter((app) => app.to === "/house")).toHaveLength(1);
  expect(filterApps(APP_CATALOG, "lights").map((app) => app.to)).toContain("/house");
  expect(filterApps(APP_CATALOG, "home assistant").map((app) => app.to)).toContain("/house");
  expect(PINNABLE_BUILTIN_ROUTES).toContain("/house");
});
