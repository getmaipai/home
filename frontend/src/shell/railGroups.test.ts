import { describe, expect, test } from "bun:test";
import { APP_CATALOG } from "@/shell/appCatalog";
import { ALWAYS_IN_RAIL, AUTO_COLLAPSE_PREFIXES, RAIL_GROUPS, RAIL_GROUP_BY_APP_ID, railGroupForApp, railAutoCollapseActive, railItemsForCatalog, routeAutoCollapses } from "@/shell/railGroups";

describe("rail group mapping", () => {
  test("covers every core catalog route and keeps Main heading free", () => {
    for (const app of APP_CATALOG) expect(RAIL_GROUP_BY_APP_ID[app.to] ?? railGroupForApp(app.to)).toBeTruthy();
    expect(RAIL_GROUPS[0]).toEqual({ id: "main" });
  });

  test("the main menu has only the four fixed destinations when nothing is pinned", () => {
    expect(RAIL_GROUPS.some((group) => group.id === "create")).toBe(false);
    expect(ALWAYS_IN_RAIL.size).toBe(0);
    for (const to of ["/apps/audio", "/apps/video", "/apps/image", "/apps/elements"]) expect(railGroupForApp(to)).toBe("create");
    expect(railGroupForApp("/apps/code")).toBe("main");
    const apps = [
      { to: "/apps/audio", label: "Audio", icon: "headphones", description: "" },
      { to: "/apps/video", label: "Video", icon: "film", description: "" },
      { to: "/apps/image", label: "Image", icon: "image", description: "" },
      { to: "/apps/elements", label: "Elements", icon: "layers", description: "" },
      { to: "/apps/code", label: "Code", icon: "code", description: "" },
    ] as unknown as Parameters<typeof railItemsForCatalog>[0];
    const core = ["/chat", "/media", "/files", "/people"];
    expect(railItemsForCatalog([], []).map((item) => item.href)).toEqual(core);
    expect(railItemsForCatalog([], [], [{ id: "extra", label: "Activity", icon: "activity", href: "/activity", group: "tools" }]).map((item) => item.href)).toEqual(["/activity", ...core]);
    expect(railItemsForCatalog(apps, []).map((item) => item.href)).toEqual(core);
    for (const app of apps) {
      expect(railItemsForCatalog(apps, [app.to]).map((item) => item.href)).toContain(app.to);
      expect(railItemsForCatalog(apps, []).map((item) => item.href)).not.toContain(app.to);
    }
  });

  test("routes owning a side column auto-collapse, with siblings staying open", () => {
    expect(AUTO_COLLAPSE_PREFIXES).toEqual(["/chat", "/settings", "/files", "/media", "/apps/audio", "/apps/video", "/apps/podcasts", "/apps/image", "/apps/elements", "/apps/code"]);
    for (const path of ["/chat", "/chat/projects", "/settings/profile", "/files", "/apps/audio", "/apps/audio/play", "/apps/video/edit", "/apps/podcasts", "/apps/podcasts/episodes", "/apps/image/templates"]) {
      expect(routeAutoCollapses(path)).toBe(true);
    }
    for (const path of ["/", "/apps/weather", "/apps/news"]) expect(routeAutoCollapses(path)).toBe(false);
  });

  test("the grouped list keeps the same app destinations available in both rail states", () => {
    const items = railItemsForCatalog(APP_CATALOG);
    const destinations = new Set(items.map((item) => item.href));
    for (const path of ["/chat", "/media", "/files", "/people"]) expect(destinations.has(path)).toBe(true);
    for (const app of APP_CATALOG) expect(railGroupForApp(app.to)).toBeTruthy();
    expect(items.every((item) => Boolean(item.group))).toBe(true);
  });

  test("keeps fixed places out of the pins, draws every pin, and reinterprets the old defaults", () => {
    const legacyRoutes = ["/apps/wikipedia", "/apps/browser", "/apps/books", "/apps/news", "/apps/podcasts", "/apps/shows", "/apps/weather", "/apps/audio", "/apps/image", "/apps/video"];
    const code = { to: "/apps/code", label: "Code", icon: "code", description: "" };
    const legacyApps = legacyRoutes.map((to) => ({ to, label: to.slice(6), icon: "app", description: "" }));
    const legacyItems = railItemsForCatalog([code, ...legacyApps] as never, ["/activity", ...legacyRoutes], [{ id: "activity", label: "Activity", icon: "activity", href: "/activity", group: "tools" }]);
    expect(legacyItems.map((item) => item.label)).toEqual(["Activity", "Chat", "Media", "Library", "Family", "wikipedia", "browser", "books", "news", "podcasts", "shows", "weather", "audio", "image", "video"]);
    expect(RAIL_GROUPS.some((group) => group.label === "Tools")).toBe(false);

    const pins = Array.from({ length: 8 }, (_, i) => ({ to: `/apps/custom${i}`, label: `Custom ${i}`, icon: "app", description: "" }));
    const saved = ["/activity", ...pins.map((app) => app.to)];
    expect(railItemsForCatalog(pins as never, saved).filter((item) => item.href.startsWith("/apps/")).map((item) => item.href)).toEqual(pins.map((app) => app.to));
    expect(saved).toHaveLength(9);
  });

  test("an app pinned after six others stays in the rail, in the order it was pinned", () => {
    const apps = ["audio", "books", "news", "podcasts", "shows", "weather", "video"].map((id) => ({ to: `/apps/${id}`, label: id, icon: "app", description: "" }));
    const order = ["/apps/weather", "/apps/audio", "/apps/books", "/apps/news", "/apps/podcasts", "/apps/shows", "/apps/video"];
    expect(railItemsForCatalog(apps as never, order).filter((item) => item.href.startsWith("/apps/")).map((item) => item.href)).toEqual(order);
  });
});

describe("pages with their own side panel fold the menu alike", () => {
  // Media home draws the same side panel as Music, Video and Podcasts. It used to leave the menu open, so the menu closed on Chat,
  // opened again on Media and closed again on Library: the whole page slid sideways on every click.
  test("going between Chat, Media, Library and Settings never changes the menu", () => {
    for (const path of ["/chat", "/media", "/media/search", "/files", "/settings", "/apps/audio", "/apps/video"]) expect(routeAutoCollapses(path)).toBe(true);
    expect(routeAutoCollapses("/")).toBe(false);
    expect(routeAutoCollapses("/mediation")).toBe(false);
  });
});

describe("the person's click wins on pages that fold the menu", () => {
  test("chat folds by itself, a click that expands it keeps it open there, and other pages never fold", () => {
    expect(railAutoCollapseActive("/chat", false)).toBe(true);
    expect(railAutoCollapseActive("/chat", true)).toBe(false);
    expect(railAutoCollapseActive("/settings/chat", true)).toBe(false);
    expect(railAutoCollapseActive("/", false)).toBe(false);
  });
});
