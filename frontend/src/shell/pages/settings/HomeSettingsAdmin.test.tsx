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
        <Route path="settings/:section?/:detailId?/:subId?" element={<SettingsAreaPage person={person} onPersonChange={() => {}} />} />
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
    const view = open(makePerson(role), "/settings/people-safety/people");
    if (role === "adult") expect(await view.findByText("An owner or admin sets this.")).toBeTruthy();
    else await waitFor(() => expect(where(view)).not.toBe("/settings/people-safety/people"));
    expect(fixture!.requests.filter((r) => r.includes("scope=household"))).toEqual([]);
  });

  test("AI and media exposes Offline books as a page", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media");
    expect(await view.findByRole("button", { name: /^Offline books/ })).toBeTruthy();
  });

  test.each(["owner", "admin"] as const)("an %s opens it", async (role) => {
    const view = open(makePerson(role), "/settings/people-safety/people");
    expect(await view.findByRole("heading", { name: "Users" })).toBeTruthy();
    expect(where(view)).toBe("/settings/people-safety/people");
  });
});

describe("the sections that had no entry draw inside Home settings", () => {
  test("the pages retain the old household page content", () => {
    const section = (id: string) => homeArea().sections.find((candidate) => candidate.id === id)!;
    const views = (id: string) => Object.fromEntries((section(id).pages ?? []).filter((page) => page.view).map((page) => [page.id, page.view]));
    expect(views("ai-media")).toMatchObject({ models: "home.engine_admin", voices: "home.voice_catalog", commands: "home.commands", books: "home.reference_library" });
    expect(views("devices")).toMatchObject({ robots: "home.devices_admin", computers: "home.computers_admin" });
    expect((section("devices").pages ?? []).filter((page) => !page.parent).map((page) => page.id)).toEqual(["robots", "computers"]);
    expect(views("connections")).toMatchObject({ "who-connected": "home.agent_admin_status" });
    expect(views("system")).toMatchObject({ developer: "home.routing_stats", "stack-admin": "home.stack_admin_link" });
    expect(section("system").pages?.map((page) => page.id)).toEqual(expect.arrayContaining(["network", "checks", "developer"]));
  });

  const cases: Array<[string, string, string, { robots?: boolean }]> = [
    ["plugin routing stats", "/settings/system/developer", "Plugin routing", {}],
  ];
  test.each(cases)("%s", async (_name, url, heading, home) => {
    const view = open(makePerson("owner"), url, home);
    await waitFor(() => expect(where(view)).toBe(url.split("?")[0]!));
    expect(await view.findByRole("heading", { level: 2, name: heading })).toBeTruthy();
  });

  test.each([["/settings/devices/robot-password", "/settings/devices/robots"], ["/settings/devices/who-connected", "/settings/connections/who-connected"]])("the old address %s goes to its new place", async (from, to) => {
    const view = open(makePerson("owner"), from, { robots: true });
    await waitFor(() => expect(where(view)).toBe(to));
  });

  test("the Devices page has no inline add form and the add query opens its dialog", async () => {
    const page = open(makePerson("owner"), "/settings/devices/robots", { robots: true });
    await page.findByRole("button", { name: "Add a robot" });
    expect(page.queryByPlaceholderText("Six-digit code")).toBeNull();
    const dialog = open(makePerson("owner"), "/settings/devices/robots?addRobot=1", { robots: true });
    expect(await dialog.findByRole("dialog")).toBeTruthy();
    expect(await dialog.findByPlaceholderText("Six-digit code")).toBeTruthy();
    expect(dialog.getByRole("heading", { name: "Add a robot" })).toBeTruthy();
  });

  test("engine computer pairing is on the Stack admin page", async () => {
    const view = open(makePerson("owner"), "/settings/system/stack-admin");
    expect(await view.findByText("Engine computer link")).toBeTruthy();
  });

  test("Hugging Face token is on Voices", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media/voices");
    expect(await view.findByText("Hugging Face token (for voice cloning)")).toBeTruthy();
  });

  test("the robot add, install, and password sections stay hidden while Robots is off", async () => {
    const view = open(makePerson("owner"), "/settings/devices/robots", { robots: true, robotsEnabled: false });
    await waitFor(() => expect(fixture!.requests.some((r) => r.includes("/api/settings/capabilities"))).toBe(true));
    await view.findByRole("heading", { level: 2, name: "Settings" });
    expect(view.queryByRole("button", { name: "Add a robot" })).toBeNull();
    expect(view.queryByRole("heading", { name: "Robot password" })).toBeNull();
  });

  test("an admin sees them too", async () => {
    const view = open(makePerson("admin"), "/settings/system/stack-admin");
    expect(await view.findByText("Engine computer link")).toBeTruthy();
  });
});

describe("Home settings holds household scope only", () => {
  test("household pages use only household scope cards", () => {
    const scopes = homeArea().sections.filter((section) => section.scope === "household").flatMap((section) => (section.cards ?? []).filter((card) => card.group).map((card) => card.scope));
    expect(scopes.length).toBeGreaterThan(0);
    expect(scopes.every((scope) => scope === "household")).toBe(true);
  });

  test("an owner opening every Home page reads the household scope and no person's", async () => {
    for (const page of ["system", "people-safety/children", "people-safety/without-asking", "ai-media/videos", "ai-media/music", "connections/mail-calendar", "system/storage"]) {
      const view = open(makePerson("owner"), `/settings/${page}`);
      await waitFor(() => expect(where(view)).toBe(`/settings/${page}`));
      await waitFor(() => expect(fixture!.requests.some((r) => /scope=household/.test(r))).toBe(true));
      // What it may do without asking and the connections page also list the viewer's own; nobody else's person scope is ever read.
      expect(fixture!.requests.filter((r) => /scope=person/.test(r) && !((page === "people-safety/without-asking" || page === "connections/mail-calendar") && /scope=person%3Aperson-owner/.test(r)))).toEqual([]);
      cleanup();
      fixture!.restore();
      fixture = null;
    }
  });
});

describe("SETTINGS-RD-02 notice and service cards", () => {
  test.each(["owner", "admin"] as const)("%s sees What Home may notice under People and safety", async (role) => {
    const view = open(makePerson(role), "/settings/people-safety/notice", { extraKeys: rd02Keys });
    expect(await view.findByText("RD02 notice")).toBeTruthy();
  });

  test.each(["teen", "child"] as const)("%s does not see What Home may notice", async (role) => {
    const view = open(makePerson(role), "/settings/people-safety/notice", { extraKeys: rd02Keys });
    await waitFor(() => expect(where(view)).toBe("/settings/account/profile"));
    expect(view.queryByText("What Home may notice")).toBeNull();
    expect(view.queryByText("RD02 notice")).toBeNull();
  });

  test.each([["cameras", "camera"], ["plex", "media"], ["storage-files", "storage"], ["other", "other"], ["mail-checks", "mail"]])("Connections, %s draws its service group", async (page, name) => {
    const view = open(makePerson("owner"), `/settings/connections/${page}`, { extraKeys: rd02Keys });
    expect(await view.findByText(`RD02 ${name}`)).toBeTruthy();
  });
});

describe("Media cards (VIDEO-SETTINGS-04)", () => {
  const specCards = () => homeArea().sections.find((section) => section.id === "ai-media")!.pages!.filter((page) => ["pictures", "videos", "music"].includes(page.id)).flatMap((page) => page.cards ?? []);

  test("every card the spec names by view has a view that draws, and none is left blank", () => {
    const named = specCards().filter((card) => card.view).map((card) => card.view);
    expect(named).toEqual(["home.media_pictures", "home.media_kids", "home.media_styles", "home.media_videos", "home.media_music"]);
  });

  test("the Pictures tab draws the picture keys and the Children and teens card with its four keys", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media/pictures");
    expect(await view.findByText("Adults can make pictures")).toBeTruthy();
    expect(await view.findByText("Children and teens")).toBeTruthy();
    for (const label of ["Let children make cartoon pictures and videos", "Cartoon pictures a child can make each day", "Cartoon videos a child can make each day", "Family can make pictures, videos and songs of each other"]) {
      expect(await view.findByText(label)).toBeTruthy();
    }
  });

  test("the Videos, Music and Styles tabs draw their keys", async () => {
    const videos = open(makePerson("owner"), "/settings/ai-media/videos");
    expect(await videos.findByText("Video making")).toBeTruthy();
    cleanup();
    const music = open(makePerson("owner"), "/settings/ai-media/music");
    expect(await music.findByText("Adults can make songs")).toBeTruthy();
    expect(await music.findByText("Song length")).toBeTruthy();
    cleanup();
    const styles = open(makePerson("owner"), "/settings/ai-media/pictures");
    expect(await styles.findByText("Adult-only styles")).toBeTruthy();
    expect(styles.queryByText("Use Civitai")).toBeNull();
  });

  // One screen per test: three in one took past the 5 s limit on a loaded machine, and the render it left behind failed the next test.
  test("the Pictures tab has its models link row from the spec copy, and no old style list", async () => {
    const pictures = open(makePerson("owner"), "/settings/ai-media/pictures");
    expect(await pictures.findByText("Picture models")).toBeTruthy();
    expect(pictures.getByText("Choose which models make Standard and Boost pictures.")).toBeTruthy();
    expect(pictures.queryByText("Quick and Detailed pictures")).toBeNull();
    expect(pictures.queryByText("Add a style")).toBeNull();
  });

  test("the Videos tab has its link rows from the spec copy, and no Quick and Detailed section", async () => {
    const videos = open(makePerson("owner"), "/settings/ai-media/videos");
    expect(await videos.findByText("Video models")).toBeTruthy();
    expect(videos.getByText(/Max is for the people you allow/)).toBeTruthy();
    expect(videos.getByRole("button", { name: "Open Styles" })).toBeTruthy();
    expect(videos.queryByText("Quick and Detailed videos")).toBeNull();
    expect(videos.queryByText("Video styles")).toBeNull();
  });

  test("the Music tab has its models link row", async () => {
    const music = open(makePerson("owner"), "/settings/ai-media/music");
    expect(await music.findByText("Song models")).toBeTruthy();
  });

  test("Open Styles on the Videos tab opens the Styles tab", async () => {
    const videos = open(makePerson("owner"), "/settings/ai-media/videos");
    (await videos.findByRole("button", { name: "Open Styles" })).click();
    await waitFor(() => expect(where(videos)).toBe("/settings/ai-media/pictures"));
    expect(await videos.findByText("Adult-only styles")).toBeTruthy();
  });

  test("the retired Media library tab opens the first tab", async () => {
    const view = open(makePerson("owner"), "/settings/media?tab=media-library");
    expect(await view.findByText("Adults can make pictures")).toBeTruthy();
  });
});
