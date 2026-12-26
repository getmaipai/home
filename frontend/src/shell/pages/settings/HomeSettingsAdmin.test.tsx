// ADMIN-HOME-SETTINGS-01: Home settings is the one household area. A person
// who is not an owner or admin lands on Account; the five household sections
// that had no entry draw inside it as trail views; and the area holds
// household scope only.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { SettingsAreaPage } from "@/shell/pages/settings/SettingsAreaPage";
import { SETTINGS_AREAS } from "@/shell/pages/settings/settingsAreas";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import type { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import type { Roster } from "@/lib/api";

let fixture: HomeFixture | null = null;
const realFetch = globalThis.fetch;

function Where() {
  const { pathname } = useLocation();
  return <output data-testid="where">{pathname}</output>;
}

function open(person: Roster, url: string, home: Parameters<typeof mockHome>[0] = {}) {
  fixture = mockHome(home);
  // The five moved sections each read their own route; the settings fixture
  // answers the rest. Unlisted routes fall through to it.
  const settingsFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = (typeof input === "string" ? input : input.toString()).split("?")[0]!;
    const json = (body: unknown) => Promise.resolve(Response.json(body));
    if (path.endsWith("/api/engine-link/credentials")) return json({ paired: false });
    if (path.endsWith("/api/devices/discover-robots")) return json([]);
    // STACK-LORAS-01: the Styles tab is the shared Styles page over Home's pass-through; an empty library and no sources are enough here.
    if (path === "/api/loras/stack") return json({ loras: [], trash_days: 30 });
    if (path === "/api/loras/stack/sources") return json({ sources: [] });
    if (path.endsWith("/api/plugins/stats")) return json({ total: 0, fallthroughRate: null, byCommand: [] });
    return settingsFetch(input, init);
  }) as typeof fetch;
  const restoreSettings = fixture.restore;
  fixture.restore = () => { restoreSettings(); globalThis.fetch = realFetch; };
  const view = renderWithQueryClient(
    <MemoryRouter initialEntries={[url]}>
      <Where />
      <Routes>
        <Route path="settings/:section?/:detailId?" element={<SettingsAreaPage person={person} onPersonChange={() => {}} />} />
      </Routes>
    </MemoryRouter>,
  );
  return Object.assign(view, within(document.body));
}

const where = (view: ReturnType<typeof open>) => view.getByTestId("where").textContent;

const homeArea = () => SETTINGS_AREAS.find((area) => area.id === "settings")!;
const rd02Keys = [
  ["notice", "household.notice"],
  ["camera", "household.service_cameras"],
  ["media", "household.service_media"],
  ["storage", "household.service_storage"],
  ["other", "household.service_other"],
  ["mail", "household.service_mail"],
].map(([name, lives_in]) => ({ key: `test.rd02.${name}`, scope: "household", selector: "boolean", default: false, label: `RD02 ${name}`, level: "advanced", lives_in, honoured_by: ["home"] }) as unknown as SettingsKey);

afterEach(() => {
  cleanup();
  fixture?.restore();
  fixture = null;
});

describe("who may open Home settings", () => {
  test.each(["adult", "teen", "child", "guest"] as const)("a %s opening /settings/home gets a plain line or a quiet redirect, and no household request is made (UNSEEN-01)", async (role) => {
    const view = open(makePerson(role), "/settings/household");
    if (role === "adult") expect(await view.findByText("An owner or admin sets this.")).toBeTruthy();
    else await waitFor(() => expect(where(view)).not.toBe("/settings/household"));
    expect(fixture!.requests.filter((r) => r.includes("scope=household"))).toEqual([]);
  });

  test("Search and web exposes Offline books as a Search tab", async () => {
    const view = open(makePerson("owner"), "/settings/search");
    expect(await view.findByRole("tab", { name: "Offline books" })).toBeTruthy();
  });

  test.each(["owner", "admin"] as const)("an %s opens it", async (role) => {
    const view = open(makePerson(role), "/settings/household");
    await waitFor(() => expect(where(view)).toBe("/settings/household"));
  });
});

describe("the sections that had no entry draw inside Home settings", () => {
  test("tab views retain the old household page content", () => {
    const tabViews = Object.fromEntries(homeArea().sections.map((section) => [section.id, Object.fromEntries((section.tabs ?? []).filter((tab) => tab.view).map((tab) => [tab.id, tab.view]))]));
    expect(tabViews.stack).toMatchObject({ general: "stack.general", models: "home.engine_admin", engines: "stack.engines", monitor: "stack.monitor", maintain: "stack.maintain" });
    // VIDEO-SETTINGS-04: the four tabs of Media have no tab view; their cards carry the views (see the next test).
    expect(Object.keys(tabViews.media ?? {})).toEqual([]);
    expect(homeArea().sections.find((section) => section.id === "media")?.tabs?.map((tab) => tab.id)).toEqual(["pictures", "videos", "music"]);
    expect(tabViews.apps).toMatchObject({ robot: "home.devices_admin" });
    expect(homeArea().sections.find((section) => section.id === "apps")?.tabs?.[0]?.id).toBe("robot");
    expect(tabViews.advanced).toMatchObject({ developer: "home.routing_stats" });
    expect(tabViews.advanced).toMatchObject({ developer: "home.routing_stats" });
    expect(homeArea().sections.find((section) => section.id === "advanced")?.tabs?.map((tab) => tab.id)).toEqual(["network", "checks", "developer"]);
  });


  const cases: Array<[string, string, string, { robots?: boolean }]> = [
    ["robot passwords", "/settings/apps", "Robot password", { robots: true }],
    ["plugin routing stats", "/settings/advanced?tab=developer", "Plugin routing", {}],
  ];
  test.each(cases)("%s", async (_name, url, heading, home) => {
    const view = open(makePerson("owner"), url, home);
    await waitFor(() => expect(where(view)).toBe(url.split("?")[0]!));
    expect(await view.findByRole("heading", { name: heading })).toBeTruthy();
  });

  test("the Devices page has no inline add form and the add query opens its dialog", async () => {
    const page = open(makePerson("owner"), "/settings/apps?tab=robot", { robots: true });
    await page.findByRole("button", { name: "Add a robot" });
    expect(page.queryByPlaceholderText("Six-digit code")).toBeNull();
    const dialog = open(makePerson("owner"), "/settings/apps?tab=robot&addRobot=1", { robots: true });
    expect(await dialog.findByRole("dialog")).toBeTruthy();
    expect(await dialog.findByPlaceholderText("Six-digit code")).toBeTruthy();
    expect(dialog.getByRole("heading", { name: "Add a robot" })).toBeTruthy();
  });

  test("engine computer pairing is on Engines", async () => {
    const view = open(makePerson("owner"), "/settings/stack?tab=engines");
    expect(await view.findByText("Engine computer link")).toBeTruthy();
  });

  test("Hugging Face token is on Advanced", async () => {
    const view = open(makePerson("owner"), "/settings/stack?tab=maintain");
    expect(await view.findByText("Hugging Face token (for voice cloning)")).toBeTruthy();
  });

  test("the robot add, install, and password sections stay hidden while Robots is off", async () => {
    const view = open(makePerson("owner"), "/settings/apps?tab=robot", { robots: true, robotsEnabled: false });
    await waitFor(() => expect(where(view)).toBe("/settings/apps"));
    expect(view.queryByRole("button", { name: "Add a robot" })).toBeNull();
    expect(view.queryByRole("heading", { name: "Robot password" })).toBeNull();
  });

  test("an admin sees them too", async () => {
    const view = open(makePerson("admin"), "/settings/stack?tab=engines");
    expect(await view.findByText("Engine computer link")).toBeTruthy();
  });
});

describe("Home settings holds household scope only", () => {
  test("household pages use only household scope cards", () => {
    const scopes = homeArea().sections.filter((section) => section.scope === "household").flatMap((section) => (section.cards ?? []).filter((card) => card.group).map((card) => card.scope));
    expect(scopes.length).toBeGreaterThan(0);
    expect(scopes.every((scope) => scope === "household")).toBe(true);
  });

  test("an owner opening every Home section reads the household scope and no person's", async () => {
    for (const page of ["household", "privacy", "media", "home-voice", "apps", "backups"]) {
      const view = open(makePerson("owner"), `/settings/${page}`);
      await waitFor(() => expect(where(view)).toBe(`/settings/${page}`));
      await waitFor(() => expect(fixture!.scopes.length).toBeGreaterThan(0));
      expect(fixture!.requests.some((r) => /scope=household/.test(r))).toBe(true);
      // Privacy also lists the viewer's own written approval rules; nobody else's person scope is ever read.
      expect(fixture!.requests.filter((r) => /scope=person/.test(r) && !(page === "privacy" && /scope=person%3Aperson-owner/.test(r)))).toEqual([]);
      cleanup();
      fixture!.restore();
      fixture = null;
    }
  });
});

describe("SETTINGS-RD-02 notice and service cards", () => {
  test.each(["owner", "admin"] as const)("%s sees What Home may notice on Privacy", async (role) => {
    const view = open(makePerson(role), "/settings/privacy?tab=privacy", { extraKeys: rd02Keys });
    expect(await view.findByText("What Home may notice")).toBeTruthy();
  });

  test.each(["teen", "child"] as const)("%s does not see What Home may notice", async (role) => {
    const view = open(makePerson(role), "/settings/privacy?tab=privacy", { extraKeys: rd02Keys });
    await waitFor(() => expect(view.queryByText("What Home may notice")).toBeNull());
  });

  test("Connections shows one card for each service group", async () => {
    const view = open(makePerson("owner"), "/settings/apps?tab=integrations", { extraKeys: rd02Keys });
    for (const label of ["Cameras (Frigate)", "Plex and Overseerr", "Storage and files", "Other services", "Mail checks"]) {
      expect(await view.findByText(label)).toBeTruthy();
    }
  });
});

describe("Media cards (VIDEO-SETTINGS-04)", () => {
  const specCards = () => homeArea().sections.find((section) => section.id === "media")!.cards ?? [];

  test("every card the spec names by view has a view that draws, and none is left blank", () => {
    const named = specCards().filter((card) => card.view).map((card) => card.view);
    expect(named).toEqual(["home.media_pictures", "home.media_kids", "home.media_videos", "home.media_music"]);
  });

  test("the Pictures tab draws the picture keys and the Children and teens card with its four keys", async () => {
    const view = open(makePerson("owner"), "/settings/media?tab=pictures");
    expect(await view.findByText("Adults can make pictures")).toBeTruthy();
    expect(await view.findByText("Children and teens")).toBeTruthy();
    for (const label of ["Let children make cartoon pictures and videos", "Cartoon pictures a child can make each day", "Cartoon videos a child can make each day", "Family can make pictures, videos and songs of each other"]) {
      expect(await view.findByText(label)).toBeTruthy();
    }
  });

  test("the Videos, Music and Styles tabs draw their keys", async () => {
    const videos = open(makePerson("owner"), "/settings/media?tab=videos");
    expect(await videos.findByText("Video making")).toBeTruthy();
    cleanup();
    const music = open(makePerson("owner"), "/settings/media?tab=music");
    expect(await music.findByText("Adults can make songs")).toBeTruthy();
    expect(await music.findByText("Song length")).toBeTruthy();
    cleanup();
    const styles = open(makePerson("owner"), "/settings/stack?tab=styles");
    expect(await styles.findByText("Adult-only styles")).toBeTruthy();
    expect(styles.queryByText("Use Civitai")).toBeNull();
  });

  test("each tab has its link rows from the spec copy, and no old style list or Quick and Detailed section", async () => {
    const pictures = open(makePerson("owner"), "/settings/media?tab=pictures");
    expect(await pictures.findByText("Picture models")).toBeTruthy();
    expect(pictures.getByText("Choose which models make Standard and Boost pictures.")).toBeTruthy();
    expect(pictures.queryByText("Quick and Detailed pictures")).toBeNull();
    expect(pictures.queryByText("Add a style")).toBeNull();
    cleanup();
    const videos = open(makePerson("owner"), "/settings/media?tab=videos");
    expect(await videos.findByText("Video models")).toBeTruthy();
    expect(videos.getByText(/Max is for the people you allow/)).toBeTruthy();
    expect(videos.getByRole("button", { name: "Open Styles" })).toBeTruthy();
    expect(videos.queryByText("Quick and Detailed videos")).toBeNull();
    expect(videos.queryByText("Video styles")).toBeNull();
    cleanup();
    const music = open(makePerson("owner"), "/settings/media?tab=music");
    expect(await music.findByText("Song models")).toBeTruthy();
  });

  test("Open Styles on the Videos tab opens the Styles tab", async () => {
    const videos = open(makePerson("owner"), "/settings/media?tab=videos");
    (await videos.findByRole("button", { name: "Open Styles" })).click();
    await waitFor(() => expect(where(videos)).toBe("/settings/stack"));
    expect(await videos.findByText("Adult-only styles")).toBeTruthy();
  });

  test("the retired Media library tab opens the first tab", async () => {
    const view = open(makePerson("owner"), "/settings/media?tab=media-library");
    expect(await view.findByText("Adults can make pictures")).toBeTruthy();
  });
});
