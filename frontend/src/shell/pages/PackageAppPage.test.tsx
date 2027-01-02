// APP-KIND-04: a package app opens at /apps/<id> and /apps/<id>/<page> with no rebuild, inside the permanent
// rail, from a fixture package the hub lists. Home has no per-package code: the page is schema data.
// UI-SPEED-05: Home and Chat are their own chunks now; loaded here up front so a test never waits on a chunk.
import "@/shell/pages/ChatPage";
import "@/shell/pages/DashboardPage";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes as RouterRoutes, useLocation } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import weatherCard from "@maipai/spec/fixtures/answer-block/valid-weather_card.json";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { Routes } from "@/shell/Routes";
import { audioSidebarActivePage, shouldShowPackageBack } from "./PackageAppPage";
import { mockHome, makePerson, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import { render } from "@testing-library/react";
import type { AppRow } from "@/lib/api";

const originalMatchMedia = window.matchMedia;
const originalWidth = window.innerWidth;

const row: AppRow = {
  package: "demo",
  page: "index",
  label: "Demo weather",
  icon: "cloud-sun",
  description: "A fixture app.",
  category: "Utilities",
  keywords: ["forecast"],
  sections: [{ page: "week", label: "Week", icon: null }],
  to: "/apps/demo",
  incognito: "unaffected",
};
const indexPage = {
  type: "page",
  id: "demo",
  title: "Demo",
  body: [
    { type: "picker", state: "place", label: "Place", leading: [{ value: "current", label: "Current location", needs: "geolocation" }], bind: { source: "package", path: "places" }, item_key_field: "id", item_label_field: "label" },
    { type: "answer_blocks", bind: { source: "package", path: "forecast", params: { place: "$state.place" } }, empty_state: { type: "empty_state", icon: "cloud-off", text: "No weather right now." } },
  ],
};
const weekPage = { type: "page", id: "week", title: "Week", body: [{ type: "empty_state", icon: "calendar", text: "The week ahead is quiet." }] };
const musicRow: AppRow = {
  package: "audio",
  page: "index",
  label: "Audio",
  icon: "music",
  description: "A fixture music app.",
  category: "Media",
  keywords: [],
  sections: [],
  to: "/apps/audio",
  incognito: "unaffected",
};
const musicIndexPage = { type: "page", id: "index", title: "Audio", body: [{ type: "empty_state", icon: "music", text: "No music yet." }] };
const musicStationPage = { type: "page", id: "station", title: "Station", body: [{ type: "empty_state", icon: "radio", text: "Live radio station." }] };
const musicAlbumPage = { type: "page", id: "album", title: "Album", body: [{ type: "empty_state", icon: "disc", text: "Album details." }] };
const videoWatchPage = { type: "page", id: "watch", title: "Watch", body: [{ type: "empty_state", icon: "play", text: "Video details." }] };
const mediaPageFiles = ["video", "audio", "shows", "podcasts", "books"] as const;
const mediaIndexes = Object.fromEntries(mediaPageFiles.map((packageId) => [
  packageId,
  JSON.parse(readFileSync(resolve(import.meta.dir, `../../../../backend/packages/${packageId}/pages/index.json`), "utf8")),
])) as Record<(typeof mediaPageFiles)[number], unknown>;

const newsRow: AppRow = { package: "news", page: "index", label: "News", icon: "newspaper", description: "A fixture news app.", category: "Info", keywords: [], sections: [], to: "/apps/news", incognito: "unaffected" };
const newsStoryPage = { type: "page", id: "news-story", title: "Story", body: [{ type: "answer_blocks", bind: { source: "package", path: "story", params: { id: "$state.id" } }, empty_state: { type: "empty_state", icon: "newspaper", text: "This story is not available." } }] };
function LocationProbe() { const location = useLocation(); return <output data-testid="where">{location.pathname}{location.search}</output>; }

let home: HomeFixture;
let rows: AppRow[];
let calls: string[];
let baseFetch: typeof fetch;

beforeEach(() => {
  rows = [row];
  calls = [];
  home = mockHome();
  baseFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/apps")) return Promise.resolve(Response.json(rows));
    if (url.startsWith("/api/plugins/demo/pages/index")) return Promise.resolve(rows.length ? Response.json(indexPage) : Response.json({ error: "no such app" }, { status: 404 }));
    if (url.startsWith("/api/plugins/demo/pages/week")) return Promise.resolve(Response.json(weekPage));
    if (url.startsWith("/api/plugins/audio/pages/index")) return Promise.resolve(Response.json(musicIndexPage));
    if (url.startsWith("/api/plugins/audio/pages/station")) return Promise.resolve(Response.json(musicStationPage));
    if (url.startsWith("/api/plugins/audio/pages/album")) return Promise.resolve(Response.json(musicAlbumPage));
    if (url.startsWith("/api/plugins/video/pages/watch")) return Promise.resolve(Response.json(videoWatchPage));
    if (url.startsWith("/api/plugins/news/pages/story")) return Promise.resolve(Response.json(newsStoryPage));
    if (url.startsWith("/api/plugins/news/data/story")) { calls.push(String(init?.body)); return Promise.resolve(Response.json({ as_of: "x", blocks: [] })); }
    if (url.startsWith("/api/plugins/other/pages/")) return Promise.resolve(Response.json({ error: "no such app" }, { status: 404 }));
    if (url.startsWith("/api/plugins/demo/pages/")) return Promise.resolve(Response.json({ error: "no such page" }, { status: 404 }));
    if (url.startsWith("/api/plugins/demo/data/places")) return Promise.resolve(Response.json({ as_of: "x", rows: [{ id: "pl1", label: "Cabin" }] }));
    if (url.startsWith("/api/plugins/demo/data/forecast")) {
      calls.push(String(init?.body));
      return Promise.resolve(Response.json({ as_of: "x", blocks: [weatherCard] }));
    }
    return baseFetch(input, init);
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  home.restore();
  window.matchMedia = originalMatchMedia;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
});

function open(path: string | { pathname: string; state: unknown }, width = 1440, height = 900) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  window.matchMedia = ((query: string) => ({
    matches: query.includes("pointer: coarse") ? height < 500 : query.includes("639.98") ? width < 640 : query.includes("max-width") && width <= 768,
    media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  const client = createQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <ToastProvider><TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <RouterRoutes><Route path="/*" element={<Routes person={makePerson("owner")} onSignedIn={() => {}} />} /></RouterRoutes>
          <LocationProbe />
        </MemoryRouter>
      </TooltipProvider></ToastProvider>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

describe("an app that declares a settings area", () => {
  const area = { id: "demo", title: "Demo", app: "/apps/demo", audience: { min_role: "child" }, groups: [{ label: "Demo", sections: ["places"] }], sections: [{ id: "places", label: "Places", icon: "map-pin", kind: "keys", cards: [{ label: "Places", group: "demo", scope: "person" }] }] };

  test("the shell row has a Settings button named for the app", async () => {
    rows = [{ ...row, settings_area: area } as AppRow];
    const view = open("/apps/demo");
    expect(await view.findByRole("button", { name: "Demo weather settings" })).toBeTruthy();
  });

  test("an app with no settings area has no gear", async () => {
    const view = open("/apps/demo");
    await waitFor(() => expect(view.container.querySelector('[data-slot="weather-card"]')).not.toBeNull());
    expect(view.queryByRole("button", { name: /settings/i })).toBeNull();
  });
});

describe("S3: the navigation on a package app page (PHONE-05-AMEND-01)", () => {
  // 360 and 402 wide are the phone tier: the shell draws its main-apps bar (exactly one bottom bar). 744 and 874 x 402 are at or past the 640 breakpoint, so the shell
  // draws its rail or menu instead and no bottom bar: the app's sections must still be the tab row, never a second bar.
  const sizes = [{ w: 360, h: 780, phone: true }, { w: 402, h: 874, phone: true }, { w: 874, h: 402, phone: false }, { w: 744, h: 1000, phone: false }];
  for (const size of sizes) {
    test(`${size.w} x ${size.h}: ${size.phone ? "one bottom bar, the sections are the tab row under the header" : "no section bar; the sections are reachable as tabs"}`, async () => {
      rows = [{ ...musicRow, sections: [{ page: "radio", label: "Radio", icon: null }, { page: "albums", label: "Albums", icon: null }] }];
      const view = open("/apps/audio/radio", size.w, size.h);
      await waitFor(() => expect(view.container.querySelector('[data-slot="app-section-tabs"]')).not.toBeNull());
      const bars = view.container.querySelectorAll('[data-slot="phone-nav"]');
      expect(bars.length).toBe(size.phone ? 1 : 0);
      expect(view.container.querySelector('nav[aria-label$="sections"]')).toBeNull();
      const tabs = view.getAllByRole("tab").map((tab) => tab.textContent);
      expect(tabs).toEqual(expect.arrayContaining(["Radio", "Albums"]));
      const row = view.container.querySelector('[data-slot="app-section-tabs"]')!;
      const header = view.container.querySelector("header");
      if (header) expect(header.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(view.getByRole("tab", { name: "Radio" }).getAttribute("aria-selected")).toBe("true");
    });
  }

  test("scrolls the active section pill into view", async () => {
    const scroll = spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    rows = [{ ...musicRow, sections: [{ page: "radio", label: "Radio", icon: null }, { page: "albums", label: "Albums", icon: null }] }];
    const view = open("/apps/audio/radio", 402);
    await waitFor(() => expect(view.getByRole("tab", { name: "Radio" })).toBeTruthy());
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(scroll.mock.calls[0]?.[0]).toEqual({ inline: "center", block: "nearest" });
    scroll.mockRestore();
  }, 20000);

  test("Chat on a phone keeps its one bottom bar and has no section tabs", async () => {
    const view = open("/", 402, 874);
    await waitFor(() => expect(view.container.querySelectorAll('[data-slot="phone-nav"]').length).toBe(1));
    expect(view.container.querySelector('[data-slot="app-section-tabs"]')).toBeNull();
  });
});

describe("a package app at /apps/<id>", () => {
  test("shows the page skeleton while its document loads, then removes it", async () => {
    let resolvePage!: (response: Response) => void;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/apps")) return Promise.resolve(Response.json(rows));
      if (url.startsWith("/api/plugins/demo/pages/index")) return new Promise<Response>((resolve) => { resolvePage = resolve; });
      if (url.startsWith("/api/plugins/demo/pages/week")) return Promise.resolve(Response.json(weekPage));
      return baseFetch(input, init);
    }) as typeof fetch;
    const view = open("/apps/demo");
    await waitFor(() => expect(view.container.querySelector('[data-slot="page-skeleton"]')).not.toBeNull());
    expect(view.container.querySelector('[data-slot="page-skeleton"]')).not.toBeNull();
    await act(async () => { resolvePage(Response.json(indexPage)); });
    await view.findByText("No weather right now.");
    expect(view.container.querySelector('[data-slot="page-skeleton"]')).toBeNull();
  });

  test("the audio sidebar follows the create make query", () => {
    expect(audioSidebarActivePage("create", "?make=sound")).toBe("sound-effects");
    expect(audioSidebarActivePage("create", "?make=voice")).toBe("voices");
    expect(audioSidebarActivePage("create", "?make=song")).toBe("create");
  });
  test("image Browse and Create modes use the ink tabs variant", async () => {
    const imageManifest = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../../backend/packages/image/manifest.json"), "utf8"));
    rows = [{ ...musicRow, package: "image", label: "Image", to: "/apps/image", sections: [], header: imageManifest.contributes.header } as AppRow];
    open("/apps/image", 1440);
    await waitFor(() => expect(document.querySelector('[data-slot="tabs-list"][data-variant="ink"]')).not.toBeNull());
    const modeTabs = document.querySelector('[data-slot="tabs-list"][aria-label="Image mode"]');
    expect(modeTabs?.getAttribute("data-variant")).toBe("ink");
  });

  test("on a phone the shell keeps its main-apps bar only; the app's sections are the tab row under the header (PHONE-05-AMEND-01)", async () => {
    rows = [{ ...musicRow, sections: [{ page: "station", label: "Radio", icon: null }] }];
    const view = open("/apps/audio/station", 402);
    await view.findByText("Live radio station.");
    const nav = view.container.querySelector('[data-slot="phone-nav"]')!;
    expect(nav.hasAttribute("data-floating")).toBe(true);
    expect(nav.className).toContain("rounded-full");
    expect(nav.getAttribute("aria-label")).toBe("Primary");
    expect(nav.textContent).toMatch(/Home.*Chat.*Media.*Library/);
    expect(view.container.querySelectorAll('[data-slot="phone-nav"]').length).toBe(1);
    expect(view.container.querySelector('[data-slot="app-section-tabs"]')).not.toBeNull();
  });

  test("a detail page at phone width lights no section chip", async () => {
    rows = [{ ...musicRow, sections: [{ page: "radio", label: "Radio", icon: null }, { page: "albums", label: "Albums", icon: null }] }];
    const view = open("/apps/audio/album", 402);
    await view.findByText("Album details.");
    await waitFor(() => expect(view.getAllByRole("tab").length).toBeGreaterThan(0));
    expect(view.getAllByRole("tab").filter((tab) => tab.getAttribute("aria-selected") === "true")).toEqual([]);
  });

  test("detail pages put Back in the shell header (no empty row); only video watch keeps a controls row with Minimize", async () => {
    rows = [{ ...musicRow, sections: [{ page: "radio", label: "Radio", icon: null }, { page: "albums", label: "Albums", icon: null }] }];
    let view = open("/apps/audio/station", 402);
    await view.findByText("Live radio station.");
    expect(view.queryByTestId("page-controls")).toBeNull();
    cleanup();
    view = open("/apps/audio/album", 402);
    await view.findByText("Album details.");
    expect(view.queryByTestId("page-controls")).toBeNull();
    cleanup();
    rows = [{ ...musicRow, package: "video", label: "Video", to: "/apps/video", sections: [] }];
    view = open("/apps/video/watch", 402);
    await view.findByText("Video details.");
    let controls = await view.findByTestId("page-controls");
    expect(controls.querySelector('button[aria-label="Back"]')).not.toBeNull();
    expect(controls.getAttribute("data-header-flat")).toBe(""); // the shell bar with the companion is flat on a detail page too
    expect(controls.querySelector('[aria-label="Minimize to the mini player"]')).not.toBeNull();
    expect(controls.querySelector('[data-testid="play-page-search"]')).toBeNull(); // no search page, no search button
    cleanup();
    // The phone bar is hidden on a watch page, so an app with a search page keeps a Search button in the controls row.
    rows = [{ ...musicRow, package: "video", label: "Video", to: "/apps/video", sections: [{ page: "library", label: "Library", icon: null }, { page: "search", label: "Search", icon: null }] }];
    view = open("/apps/video/watch", 402);
    await view.findByText("Video details.");
    controls = await view.findByTestId("page-controls");
    expect(controls.querySelector('[data-testid="play-page-search"]')).not.toBeNull();
  });

  test("index and news story pages have no generic controls row", async () => {
    rows = [musicRow];
    let view = open("/apps/audio", 402);
    await view.findByText("No music yet.");
    expect(view.queryByTestId("page-controls")).toBeNull();
    cleanup();
    rows = [newsRow];
    view = open("/apps/news/story?id=story-1", 402);
    await view.findByText("This story is not available.");
    expect(view.queryByTestId("page-controls")).toBeNull();
  });

  test("the shell back arrow is hidden only for an open Studio clip", () => {
    expect(shouldShowPackageBack("video", "studio", "?clip=clip-1", true, false)).toBe(false);
    expect(shouldShowPackageBack("video", "studio", "", true, false)).toBe(true);
  });

  test("Back uses the app home at history index zero and browser back otherwise", async () => {
    rows = [{ ...musicRow, sections: [{ page: "radio", label: "Radio", icon: null }] }];
    const originalState = window.history.state;
    Object.defineProperty(window.history, "state", { configurable: true, value: { idx: 0 } });
    const view = open("/apps/audio/station", 402);
    fireEvent.click(await view.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(view.getByTestId("where").textContent).toBe("/apps/audio"));
    cleanup();
    Object.defineProperty(window.history, "state", { configurable: true, value: { idx: 2 } });
    const second = open("/apps/audio/station", 402);
    fireEvent.click(await second.findByRole("button", { name: "Back" }));
    await waitFor(() => expect(second.getByTestId("where").textContent).toBe("/apps/audio/station"));
    Object.defineProperty(window.history, "state", { configurable: true, value: originalState });
  });

  test("opens, draws its page from schema data and keeps the permanent rail", async () => {
    const view = open("/apps/demo");
    await waitFor(() => expect(view.container.querySelector('[data-slot="weather-card"]')).not.toBeNull());
    expect(view.getByTestId("package-app").getAttribute("data-package")).toBe("demo");
    expect(view.getByRole("heading", { name: "Demo weather" })).toBeTruthy();
    expect(view.getByRole("combobox", { name: "Place" })).toBeTruthy();
    expect(view.container.querySelector('nav[aria-label="Primary navigation"]')).not.toBeNull();
    expect(calls[0]).toBe("{}");
  });

  test("the rail is present at 744 and 1440; at 360 and 402 the menu button replaces it (design rule S1 and S3)", async () => {
    for (const width of [360, 402, 744, 1440]) {
      const view = open("/apps/demo", width);
      await waitFor(() => expect(view.container.querySelector('[data-slot="weather-card"]')).not.toBeNull());
      const rail = view.container.querySelector('nav[aria-label="Primary navigation"]');
      const menu = view.container.querySelector('[data-slot="mobile-menu-button"]');
      if (width < 640) { expect(rail).toBeNull(); expect(menu).not.toBeNull(); }
      else { expect(rail).not.toBeNull(); expect(menu).toBeNull(); }
      cleanup();
    }
  });

  test("its sections are tabs and open at /apps/<id>/<page>", async () => {
    const view = open("/apps/demo");
    const tab = await view.findByRole("tab", { name: "Week" });
    await act(async () => { fireEvent.click(tab); });
    await view.findByText("The week ahead is quiet.");
    expect(view.container.querySelector('[data-slot="weather-card"]')).toBeNull();
  });

  test("a page the interpreter cannot parse is an error state with a retry, not a crash", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/plugins/demo/pages/index")) return Promise.resolve(Response.json({ nonsense: true }));
      return real(input, init);
    }) as typeof fetch;
    const view = open("/apps/demo");
    await view.findByText("Could not open this app. Check your connection and try again.");
    expect(view.getByRole("button", { name: /try again|retry/i })).toBeTruthy();
  });

  test("/apps/<id>/<page> opens the page directly", async () => {
    const view = open("/apps/demo/week");
    await view.findByText("The week ahead is quiet.");
  });

  test("an unknown page, an unknown app and a hidden app are all the not-found page", async () => {
    const unknownPage = open("/apps/demo/nope");
    await unknownPage.findByText(/That page does not exist/);
    cleanup();
    const unknownApp = open("/apps/other");
    await unknownApp.findByText(/That page does not exist/);
    cleanup();
    rows = [];
    const hidden = open("/apps/demo");
    await hidden.findByText(/That page does not exist/);
  });

  test("an app page has no favorites star (owner, 2026-10-25)", async () => {
    const view = open("/apps/demo");
    await view.findByRole("tablist", { name: "Sections" });
    expect(view.queryByRole("button", { name: /favorites/ })).toBeNull();
  });
});

describe("a package app page has an address of its own (News here)", () => {
  beforeEach(() => { rows = [newsRow]; });

  test("a story opened by navigation writes its id into the address, keeping the page's state", async () => {
    const view = open({ pathname: "/apps/news/story", state: { pageState: { id: "item-7" } } });
    await waitFor(() => expect(view.getByTestId("where").textContent).toBe("/apps/news/story?id=item-7"));
    await view.findByText("This story is not available.");
    expect(calls.every((body) => JSON.parse(body).id === "item-7")).toBe(true);
  });

  test("a story address opened cold (a reload, a shared link) asks the hub for that story", async () => {
    const view = open("/apps/news/story?id=item-9");
    await view.findByText("This story is not available.");
    expect(view.getByTestId("where").textContent).toBe("/apps/news/story?id=item-9");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((body) => JSON.parse(body).id === "item-9")).toBe(true);
  });
});

describe("every package app mirrors a page's arrival state into its address", () => {
  test("a page of another app opened with state names that state in its address", async () => {
    const view = open({ pathname: "/apps/demo/week", state: { pageState: { place: "pl1" } } });
    await waitFor(() => expect(view.getByTestId("where").textContent).toBe("/apps/demo/week?place=pl1"));
    await view.findByText("The week ahead is quiet.");
  });
});

describe("a media app is drawn inside the Media hub", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });
  afterEach(() => {
    sessionStorage.clear();
  });

  test("a media app at /apps/audio has the media hub frame and its column lists Audio when the person came in through Media", async () => {
    sessionStorage.setItem("maipai.media-hub", "1");
    rows = [musicRow];
    const view = open("/apps/audio");
    const frame = await view.findByTestId("media-hub-frame");
    await waitFor(() => {
      const links = frame.querySelectorAll('[data-slot="section-sidebar"] a[href^="/apps/"]');
      expect([...links].some((link) => link.textContent === "Audio")).toBe(true);
    });
  });

  test("a media app at /apps/audio is standalone, with no media hub frame, when the person did not come in through Media", async () => {
    rows = [musicRow];
    const view = open("/apps/audio");
    await view.findByText("No music yet.");
    expect(view.queryByTestId("media-hub-frame")).toBeNull();
  });

  test("a non-media app at /apps/demo has no media hub frame even when the flag is set", async () => {
    sessionStorage.setItem("maipai.media-hub", "1");
    const view = open("/apps/demo");
    await waitFor(() => expect(view.container.querySelector('[data-slot="weather-card"]')).not.toBeNull());
    expect(view.queryByTestId("media-hub-frame")).toBeNull();
  });

  test("standalone media app headings and tabs have the shared shell inset", async () => {
    const view = open("/apps/audio");
    await view.findByText("No music yet.");
    expect(view.getByTestId("package-app").className).toContain("p-4");
  });
});

describe("media index empty states", () => {
  test("real media pages never show a shelf empty line beside rows or while shelf data is loading", async () => {
    for (const packageId of mediaPageFiles) {
      const mediaRow: AppRow = { ...musicRow, package: packageId, label: packageId, to: `/apps/${packageId}` };
      rows = [mediaRow];
      const page = mediaIndexes[packageId] as { body: unknown[] };
      const paths = new Set<string>();
      const walk = (nodes: unknown[]) => {
        for (const value of nodes) {
          if (!value || typeof value !== "object") continue;
          const node = value as { type?: string; bind?: { path?: string }; main?: unknown[]; aside?: unknown[]; body?: unknown[] };
          if (node.type === "media_shelf" && node.bind?.path) paths.add(node.bind.path);
          walk(node.main ?? []);
          walk(node.aside ?? []);
          walk(node.body ?? []);
        }
      };
      walk(page.body);
      // Podcasts Home draws its Up Next and show shelves from Home components (PodcastBrowse), so its schema keeps only the episode list.
      if (paths.size === 0 && packageId === "podcasts") continue;
      if (paths.size === 0) throw new Error(`${packageId} index has no bound shelves`);
      const lastShelfEmptyText: string[] = [];
      const findLast = (nodes: unknown[]) => {
        for (const value of nodes) {
          const node = value as { type?: string; empty_state?: { text?: string }; main?: unknown[]; aside?: unknown[]; body?: unknown[] };
          if (node?.type === "media_shelf" && node.empty_state?.text) lastShelfEmptyText.push(node.empty_state.text);
          findLast(node?.main ?? []); findLast(node?.aside ?? []); findLast(node?.body ?? []);
        }
      };
      findLast(page.body);
      const visiblePath = [...paths][0]!;
      // A Response body reads once, and two bound nodes may ask for the same path (Audio binds History twice), so each
      // request gets its own Response built from the one pending payload.
      let releaseData!: (payload: unknown) => void;
      const pendingPayload = new Promise<unknown>((resolveData) => { releaseData = resolveData; });
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("/api/apps")) return Promise.resolve(Response.json(rows));
        if (url.startsWith(`/api/plugins/${packageId}/pages/index`)) return Promise.resolve(Response.json(page));
        if (url.startsWith(`/api/plugins/${packageId}/data/`)) {
          const path = url.split("/data/")[1]?.split("?")[0] ?? "";
          return path === visiblePath ? pendingPayload.then((payload) => Response.json(payload)) : Promise.resolve(Response.json([]));
        }
        return baseFetch(input, init);
      }) as typeof fetch;

      const populated = open(`/apps/${packageId}`);
      await waitFor(() => expect([...paths].every((path) => path === visiblePath || document.body.textContent?.includes("Loading") === false)).toBe(true));
      // An app's last shelf (the whole library) carries the app's one empty state, since every other shelf is hidden when empty;
      // it is the only shelf allowed an empty line.
      expect(lastShelfEmptyText.reduce((text, line) => text.replace(line, ""), document.body.textContent ?? "")).not.toMatch(/No (videos|music|shows or films|new episodes|books) yet\./i);
      await act(async () => { releaseData([{ id: `${packageId}-item`, title: "Visible item", kind: "video", thumbnail: null }]); });
      // Audio shows the same item in its quick tiles and its History shelf, so more than one button is right.
      expect((await populated.findAllByRole("button", { name: /Visible item/ })).length).toBeGreaterThan(0);
      // An app's last shelf (the whole library) carries the app's one empty state, since every other shelf is hidden when empty;
      // it is the only shelf allowed an empty line.
      expect(lastShelfEmptyText.reduce((text, line) => text.replace(line, ""), document.body.textContent ?? "")).not.toMatch(/No (videos|music|shows or films|new episodes|books) yet\./i);
      cleanup();
    }
  });
});

describe("the weather page while its places load (AUDIT-UI-01)", () => {
  test("shows the loading skeleton, not a blank page, until the places answer", async () => {
    rows = [{ package: "weather", page: "index", label: "Weather", icon: "cloud-sun", description: "Weather.", category: "Info", keywords: [], sections: [], to: "/apps/weather", incognito: "unaffected" }];
    let releasePlaces: (value: Response) => void = () => {};
    const places = new Promise<Response>((resolve) => { releasePlaces = resolve; });
    const before = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/plugins/weather/pages/index")) return Promise.resolve(Response.json(indexPage));
      if (url.startsWith("/api/plugins/weather/data/places")) return places;
      return before(input, init);
    }) as typeof fetch;
    const view = open("/apps/weather");
    expect(await view.findByRole("status", { name: "Loading weather" }, { timeout: 8000 })).toBeTruthy();
    await act(async () => { releasePlaces(Response.json({ as_of: "x", rows: [] })); });
    await waitFor(() => expect(view.queryByRole("status", { name: "Loading weather" })).toBeNull());
    globalThis.fetch = before;
  }, 30000);
});
