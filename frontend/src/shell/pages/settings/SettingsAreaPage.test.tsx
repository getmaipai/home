// APP-SET-02: the settings route, end to end at the page: the role and band
// matrix as drawn, the redirects, the requests the page makes, the deep link
// and the rail (RULES S3) on a settings route.
import { afterEach, describe, expect, test, mock } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import FullLayout from "@maipai/ui/src/dashboard/layouts/full/FullLayout";
import RailProfileMenu from "@maipai/ui/src/dashboard/layouts/full/vertical/rail/RailProfileMenu";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { CustomizeRedirect, LegacySettingsRedirect, RETIRED_ACCOUNT_SECTIONS, SettingsEntryRedirect } from "@/shell/pages/settings/SettingsEntryRedirect";
import { SettingsAreaPage } from "@/shell/pages/settings/SettingsAreaPage";
import { SETTINGS_AREAS } from "@/shell/pages/settings/settingsAreas";
import { activeAppHref, rememberLastAppRoute } from "@/shell/pages/settings/settingsBackLink";
import { GettingStarted } from "@/shell/pages/dashboard/GettingStarted";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import type { Roster } from "@/lib/api";

const originalMatchMedia = window.matchMedia;
const originalWidth = window.innerWidth;
let fixture: HomeFixture | null = null;

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.removeItem("maipai.chat.rail-collapsed");
  fixture?.restore();
  fixture = null;
  window.matchMedia = originalMatchMedia;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
});

function Where() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="where">{pathname}{search}{hash}</output>;
}

function setWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  window.matchMedia = ((query: string) => ({
    matches: query.includes("639.98") ? width < 640 : query.includes("max-width") && width <= 768,
    media: query, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

function open(person: Roster, url: string, home: Parameters<typeof mockHome>[0] = {}, width = 1440) {
  setWidth(width);
  // A test that draws twice restores the first stub before making the second: each stub remembers the fetch it replaced, so two in a
  // row left the first one installed for every later file in the process (TranscriptPanel.test.tsx then read "{}" as its language list).
  fixture?.restore();
  fixture = mockHome(home);
  const view = renderWithQueryClient(
    <MemoryRouter initialEntries={[url]}>
      <Where />
      <Routes>
        <Route path="setup/away" element={<h1>Away setup wizard</h1>} />
        <Route element={<FullLayout rail activeAppHref={activeAppHref(new URL(url, "http://home").pathname)} railProfile={<RailProfileMenu displayName={person.display_name} subtitle={person.role} settingsHref="/settings" helpHref="https://example.com/help" onLogout={() => {}} />} />}>
          <Route path="settings" element={<SettingsEntryRedirect person={person} />} />
          <Route path="settings/home/robot/:robotId" element={<LegacySettingsRedirect person={person} />} />
          <Route path="settings/home" element={<LegacySettingsRedirect person={person} />} />
          <Route path="settings/home/:legacySection" element={<LegacySettingsRedirect person={person} />} />
          {RETIRED_ACCOUNT_SECTIONS.map((name) => <Route key={name} path={`settings/account/${name}`} element={<LegacySettingsRedirect person={person} />} />)}
          <Route path="settings/chat/:legacySection" element={<LegacySettingsRedirect person={person} />} />
          <Route path="settings/:section?/:detailId?/:subId?" element={<SettingsAreaPage person={person} onPersonChange={() => {}} />} />
          <Route path="customize" element={<CustomizeRedirect person={person} />} />
          <Route path="home" element={<GettingStarted person={person} />} />
          <Route path="chat" element={<h1>Chat</h1>} />
          <Route path="status" element={<h1>Status</h1>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  return Object.assign(view, within(document.body));
}

const where = (view: ReturnType<typeof open>) => view.getByTestId("where").textContent;
/** A row of a section's page list (`/settings/<section>`): the pages that were tabs. */
const pageRow = (view: ReturnType<typeof open>, name: string) => view.queryByRole("button", { name: new RegExp(`^${name}(:|$)`) });
const column = (_view: ReturnType<typeof open>) => document.body.querySelector<HTMLElement>('[data-slot="settings-column"]')!;
const rows = (view: ReturnType<typeof open>) => [...within(column(view)).queryAllByRole("link")].filter((link) => !link.closest('[data-slot="settings-back-link"]')).map((link) => link.textContent?.trim());

describe("the settings route", () => {
  test("Devices is only rows that open detail pages", async () => {
    const view = open(makePerson("owner"), "/settings/devices", { robots: true });
    await waitFor(() => expect(pageRow(view, "Robots")).toBeTruthy());
    expect(pageRow(view, "Computers")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Add a robot" })).toBeNull();
    fireEvent.click(pageRow(view, "Computers")!);
    await waitFor(() => expect(where(view)).toBe("/settings/devices/computers"));
  });

  test("with Robots off the robot rows are hidden and the computer rows stay", async () => {
    const view = open(makePerson("owner"), "/settings/devices");
    await waitFor(() => expect(pageRow(view, "Computers")).toBeTruthy());
    expect(pageRow(view, "Places")).toBeNull();
    expect(pageRow(view, "Robot password")).toBeNull();
  });

  test("the old add-a-robot address goes to the Robots page", async () => {
    const view = open(makePerson("owner"), "/settings/devices?addRobot=1", { robots: true });
    await waitFor(() => expect(where(view)).toBe("/settings/devices/robots?addRobot=1"));
  });

  test("Profile's PIN and Password are detail pages, not tabs", async () => {
    const view = open(makePerson("child"), "/settings/account/profile?tab=password");
    await waitFor(() => expect(where(view)).toBe("/settings/account/profile/password"));
    expect(await view.findByText("Type it again")).toBeTruthy();
    expect(view.queryByRole("tab")).toBeNull();
  });
  test("the setup checklist is not on System (it is on the Home page)", async () => {
    const system = open(makePerson("owner"), "/settings/system", { setupChecklist: [{ id: "family", title: "Add family", reason: "Set up people.", done: false, open: { label: "Open People", href: "/settings/people-safety/people" } }] });
    expect(await system.findByText("Applies to everyone at home")).toBeTruthy();
    expect(system.queryByText("Finish setting up")).toBeNull();
  });

  test("on Home, Not now writes the dismissal setting and leaves pinned apps byte-identical", async () => {
    const view = open(makePerson("owner"), "/home", {
      pinnedApps: ["existing-app"],
      setupChecklist: [
        { id: "family", title: "Add your family", reason: "Home works best when everyone has their own account.", done: false, open: { label: "Open People", href: "/settings/people-safety/people" } },
        { id: "backup-target", title: "Choose where backups go", reason: "A second place keeps a copy if this computer fails.", done: true, open: { label: "Open Storage and backups", href: "/settings/system/storage" } },
      ],
    });
    await waitFor(() => expect(view.getByText("1 thing left to finish setting up.")).toBeTruthy());
    const pinnedAppsBefore = fixture!.pinnedAppsValue();
    fireEvent.click(view.getByRole("button", { name: "Not now Add your family" }));
    await waitFor(() => expect(fixture!.puts).toContainEqual({ scope: "person:person-owner", key: "setup.checklist_dismissed", value: JSON.stringify(["family"]) }));
    expect(fixture!.puts.some((setting) => setting.key === "ui.pinned_apps")).toBe(false);
    expect(fixture!.pinnedAppsValue()).toBe(pinnedAppsBefore);
  });

  test("an adult asking for Home settings sees why access is refused and can open their settings", async () => {
    const adult = makePerson("adult");
    const view = open(adult, "/settings/ai-media/models");
    expect(await view.findByText("An owner or admin sets this.")).toBeTruthy();
    expect(view.getByRole("link", { name: "Open your settings" }).getAttribute("href")).toBe("/settings/account/profile");
    expect(where(view)).toBe("/settings/ai-media/models");
    expect(fixture!.scopes).not.toContain("household");
    expect(fixture!.requests.filter((r) => r.includes("scope=household"))).toEqual([]);
  });

  test("the column is a plain Settings title and the audience note sits in the page, not the column", async () => {
    const home = open(makePerson("owner"), "/settings/system");
    expect(await home.findByRole("heading", { level: 2, name: "Settings" })).toBeTruthy();
    expect(within(column(home)).queryByText("Applies to everyone at home")).toBeNull();
    expect(home.getByText("Applies to everyone at home")).toBeTruthy();
    expect(within(column(home)).queryAllByRole("link", { name: /^Back\b/ }).map((link) => link.textContent)).toEqual([]); // a back link, not the Backups area
  });

  test("a personal page has no audience note and the same plain column", async () => {
    const personal = open(makePerson("adult"), "/settings/assistant/chat");
    expect(await personal.findByRole("heading", { level: 2, name: "Settings" })).toBeTruthy();
    expect(personal.queryByText("Only you")).toBeNull();
  });

  test("an owner opens Settings and sees the personal and household pages together", async () => {
    const view = open(makePerson("owner"), "/settings/people-safety");
    await waitFor(() => expect(where(view)).toBe("/settings/people-safety"));
    expect(rows(view)).toEqual(["Account", "Look and ease", "Assistant", "Notifications", "Privacy and memory", "People and safety", "AI and media", "Devices", "Connections", "System"]);
    expect(view.getByRole("heading", { level: 1, name: /^People and safety$/ })).toBeTruthy();
  });

  test("people and safety has one People entry", async () => {
    const view = open(makePerson("owner"), "/settings/people-safety");
    await waitFor(() => expect(where(view)).toBe("/settings/people-safety"));
    expect(pageRow(view, "People")).toBeTruthy();
    expect(rows(view).filter((name) => name.includes("Users, Family"))).toEqual([]);
  });

  test("system Telegram messages are admin only and coding ones need coding access", () => {
    const pages = SETTINGS_AREAS.find((area) => area.id === "settings")!.sections.find((section) => section.id === "notifications")!.pages!;
    expect(pages.find((page) => page.id === "telegram-system")).toMatchObject({ min_role: "admin" });
    expect(pages.find((page) => page.id === "telegram-coding")).toMatchObject({ needs: ["coding.allowed_for_me"] });
  });

  test("the adults-only notice switches are offered to adults only", () => {
    const pages = SETTINGS_AREAS.find((area) => area.id === "settings")!.sections.find((section) => section.id === "notifications")!.pages!;
    expect(pages.find((page) => page.id === "telegram-adults")).toMatchObject({ min_role: "adult", cards: [{ group: "person.telegram_adults" }] });
  });

  test("without asking is not declared for adults", () => {
    const page = SETTINGS_AREAS.find((area) => area.id === "settings")!.sections.find((section) => section.id === "people-safety")!.pages!.find((item) => item.id === "without-asking");
    expect(page?.min_role).toBe("admin");
  });

  test("notice copy uses plain words", () => {
    const strings = JSON.stringify(SETTINGS_AREAS.find((area) => area.id === "settings")!.sections);
    expect(strings).not.toContain("JSON map");
  });

  test("only an owner or admin sees the Who is connected page; an adult does not", async () => {
    const adult = open(makePerson("adult"), "/settings/connections");
    expect(await adult.findByText("An owner or admin sets this.")).toBeTruthy();
    expect(pageRow(adult, "Who is connected")).toBeNull();
    adult.unmount();
    const direct = open(makePerson("adult"), "/settings/connections/who-connected");
    expect(await direct.findByText("An owner or admin sets this.")).toBeTruthy();
    direct.unmount();
    const admin = open(makePerson("admin"), "/settings/connections");
    await waitFor(() => expect(pageRow(admin, "Who is connected")).toBeTruthy());
  });

  test("robot detail is rows that open Overview, Behavior and Access pages", async () => {
    const view = open(makePerson("owner"), "/settings/devices/d1", { robots: true });
    for (const name of ["Overview", "Behavior", "Access"]) expect(await view.findByRole("link", { name })).toHaveAttribute("href", `/settings/devices/d1/${name.toLowerCase()}`);
    expect(view.queryByRole("tab")).toBeNull();
  });

  test("a robot's page does not draw the Devices menu under it", async () => {
    const view = open(makePerson("owner"), "/settings/devices/d1", { robots: true });
    await view.findByRole("link", { name: "Behavior" });
    for (const name of ["Robots", "Computers", "Robot settings", "Places", "Connectors"]) expect(pageRow(view, name)).toBeNull();
  });

  test("Robots holds Robot settings, Places and Connectors; Devices lists only Robots and Computers", async () => {
    const devices = open(makePerson("owner"), "/settings/devices", { robots: true });
    await waitFor(() => expect(pageRow(devices, "Computers")).not.toBeNull());
    for (const name of ["Robot settings", "Places", "Connectors", "Robot password", "Who is connected"]) expect(pageRow(devices, name)).toBeNull();
    devices.unmount();
    const robots = open(makePerson("owner"), "/settings/devices/robots", { robots: true });
    for (const name of ["Robot settings", "Places", "Connectors"]) await waitFor(() => expect(pageRow(robots, name)).not.toBeNull());
    expect(pageRow(robots, "Robot password")).toBeNull();
  });

  test("a new settings page opens at its top, not where the last one was scrolled", async () => {
    const view = open(makePerson("owner"), "/settings/devices", { robots: true });
    await waitFor(() => expect(pageRow(view, "Computers")).not.toBeNull());
    document.body.querySelector<HTMLElement>('[data-slot="settings-content"]')!.scrollTop = 160;
    fireEvent.click(pageRow(view, "Computers")!);
    await waitFor(() => expect(where(view)).toBe("/settings/devices/computers"));
    expect(document.body.querySelector<HTMLElement>('[data-slot="settings-content"]')!.scrollTop).toBe(0);
  });

  test("an old robot tab address redirects to its page", async () => {
    const view = open(makePerson("owner"), "/settings/devices/d1?tab=behaviour", { robots: true });
    await waitFor(() => expect(where(view)).toBe("/settings/devices/d1/behavior"));
  });

  test("a robot's Behavior page draws that page and Access draws its own", async () => {
    const view = open(makePerson("owner"), "/settings/devices/d1/access", { robots: true });
    expect(await view.findByRole("button", { name: "Save name and area" })).toBeTruthy();
    expect(view.queryByRole("link", { name: "Overview" })).toBeNull();
    expect(where(view)).toBe("/settings/devices/d1/access");
  });

  test("legacy device query replaces to the robot detail route", async () => {
    const view = open(makePerson("owner"), "/settings/home/robot?device=d1&tab=access&addRobot=1", { robots: true });
    await waitFor(() => expect(where(view)).toBe("/settings/devices/d1/access"));
  });

  test("unknown robot detail redirects to the section page", async () => {
    const view = open(makePerson("owner"), "/settings/devices/missing?tab=overview", { robots: true });
    await waitFor(() => expect(where(view)).toBe("/settings/devices"));
  });

  test("robot list row links to the route detail", async () => {
    const view = open(makePerson("owner"), "/settings/devices/robots", { robots: true });
    expect(await view.findByRole("link", { name: "Robot settings" })).toHaveAttribute("href", "/settings/devices/d1");
  });

  test("the column has no back arrow and no link out, only the title, search and the areas (Jesse, 2026-11-16)", async () => {
    rememberLastAppRoute("/files?section=all");
    const view = open(makePerson("adult"), "/settings/assistant/chat");
    expect(await view.findByRole("heading", { level: 2, name: "Settings" })).toBeTruthy();
    expect(within(column(view)).queryByRole("link", { name: /Back/ })).toBeNull();
    window.sessionStorage.clear();
  });

  test("a child is sent to their own settings from Offline books without a word (UNSEEN-01)", async () => {
    const view = open(makePerson("child"), "/settings/ai-media/books");
    await waitFor(() => expect(where(view)).toBe("/settings/account/profile"));
    expect(view.queryByText("An owner or admin sets this.")).toBeNull();
    expect(view.queryByText("Disk space")).toBeNull();
    expect(fixture!.requests.some((r) => r.includes("/api/reference/"))).toBe(false);
  });

  test.each(["child", "teen"] as const)("a %s is sent to their own settings from Engines and AI without a word (UNSEEN-01)", async (role) => {
    const view = open(makePerson(role), "/settings/ai-media/models");
    await waitFor(() => expect(where(view)).toBe("/settings/account/profile"));
    expect(view.queryByText("Where the engine runs")).toBeNull();
    expect(fixture!.requests.filter((r) => /api\/(engines|settings\?scope=household)/.test(r))).toEqual([]);
  });

  test("an admin opens Offline books on the Search area tab", async () => {
    const view = open(makePerson("admin"), "/settings/ai-media/books");
    await waitFor(() => expect(where(view)).toBe("/settings/ai-media/books"));
    expect(await view.findByRole("heading", { level: 1, name: "Offline books" })).toBeTruthy();
  });

  test("an owner manages the household command list in Home settings", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media/commands");
    await waitFor(() => expect(where(view)).toBe("/settings/ai-media/commands"));
    await waitFor(() => expect(document.body.textContent).toContain("No commands yet."));
  });

  test("the network area renders the expert port from the spec registry and confirms its new address", async () => {
    const originalConfirm = window.confirm;
    const confirm = mock(() => true);
    window.confirm = confirm;
    try {
      const view = open(makePerson("owner"), "/settings/system/network");
      const port = await view.findByLabelText("Home network port");
      fireEvent.change(port, { target: { value: "4555" } });
      fireEvent.blur(port);
      await waitFor(() => expect(confirm).toHaveBeenCalledWith("Home will restart after this is saved. Devices will use maipai.local:4555. Continue?"));
      await waitFor(() => expect(fixture!.puts).toContainEqual({ scope: "household", key: "network.hub_port", value: 4555 }));
    } finally {
      window.confirm = originalConfirm;
    }
  });

  test("Advanced checks and Developer draw the spec cards on their tabs", async () => {
    const checks = open(makePerson("owner"), "/settings/system/checks");
    // Spec 0.1.415 renamed the card (it was "Is the internet reachable").
    expect(await checks.findByText("Check whether the internet is reachable")).toBeTruthy();
    cleanup();
    fixture?.restore();
    fixture = null;
    const developer = open(makePerson("owner"), "/settings/system/developer");
    expect(await developer.findByText("Audio outside screen time")).toBeTruthy();
    // The two AI developer keys have one home, Privacy and memory, Advanced.
    expect(developer.queryByText("Selected chat model")).toBeNull();
    expect(developer.queryByText("MaiPai Stack address")).toBeNull();
  });

  test("Offline books does not draw the Search tab web search block", async () => {
    const books = open(makePerson("owner"), "/settings/ai-media/books");
    expect(await books.findByRole("heading", { level: 1, name: "Offline books" })).toBeTruthy();
    expect(books.queryByText("Web search rules")).toBeNull();
  });

  test("away wizard opens from the checklist and from Settings, network", async () => {
    const checklist = open(makePerson("owner"), "/home", {
      setupChecklist: [{ id: "away-access", title: "Set up access away from home", reason: "Tailscale lets your family reach Home when they are away.", done: false, open: { label: "Open", href: "/setup/away" } }],
    });
    fireEvent.click(await checklist.findByRole("button", { name: "Open Set up access away from home" }));
    await waitFor(() => expect(where(checklist)).toBe("/setup/away"));
    expect(checklist.getByRole("heading", { name: "Away setup wizard" })).toBeTruthy();
    cleanup();
    fixture?.restore();
    fixture = null;

    const settings = open(makePerson("owner"), "/settings/system/network");
    fireEvent.click(await settings.findByRole("link", { name: "Set up away access" }));
    await waitFor(() => expect(where(settings)).toBe("/setup/away"));
    expect(settings.getByRole("heading", { name: "Away setup wizard" })).toBeTruthy();
  });

  test("Settings, network renders no second copy of the setup steps", async () => {
    const view = open(makePerson("owner"), "/settings/system/network");
    await view.findByRole("link", { name: "Set up away access" });
    expect(view.queryByText("Install Tailscale on this computer")).toBeNull();
    expect(view.queryByText("Turn on secure addresses")).toBeNull();
    expect(view.queryByRole("img", { name: /QR code for your Home address/ })).toBeNull();
  });

  test("an admin opens the voice manager in Home settings", async () => {
    const view = open(makePerson("admin"), "/settings/ai-media/voices");
    await waitFor(() => expect(where(view)).toBe("/settings/ai-media/voices"));
    await waitFor(() => expect(view.getByRole("button", { name: "+ Add voice" })).toBeTruthy());
  });

  test("a section the viewer may not see replaces to the first visible one, naming nothing", async () => {
    const view = open(makePerson("child"), "/settings/assistant/skills");
    await waitFor(() => expect(where(view)).toBe("/settings/assistant"));
    await waitFor(() => expect(pageRow(view, "Chat")).toBeTruthy());
    expect(pageRow(view, "Skills")).toBeNull();
    cleanup();
    fixture!.restore();
    const unknown = open(makePerson("adult"), "/settings/assistant/not-a-section");
    await waitFor(() => expect(where(unknown)).toBe("/settings/assistant"));
  });

  test("/settings/<area> opens the area's first visible section on a desktop", async () => {
    const view = open(makePerson("teen"), "/settings/assistant");
    await waitFor(() => expect(where(view)).toBe("/settings/assistant"));
  });

  test("on a phone /settings/<area> shows the column alone, with its search and rows", async () => {
    const view = open(makePerson("adult"), "/settings/assistant", {}, 390);
    await waitFor(() => expect(rows(view)).toContain("Assistant"));
    expect(where(view)).toBe("/settings/assistant");
    expect(view.getByRole("searchbox", { name: "Search" })).toBeTruthy();
    expect(column(view).inert).toBe(false);
    expect(view.queryByRole("button", { name: /settings sidebar/ })).toBeNull();
  });

  test("an arrow row opened directly goes where it points", async () => {
    const view = open(makePerson("adult"), "/settings/assistant/voice");
    await waitFor(() => expect(where(view)).toBe("/settings/assistant/voice"));
  });

  test("the phone back button on a detail page is labelled with its section", async () => {
    const view = open(makePerson("adult"), "/settings/assistant/chat", {}, 390);
    await waitFor(() => expect(where(view)).toBe("/settings/assistant/chat"));
    const back = document.body.querySelector("[data-slot=\"settings-back\"]");
    expect(back?.textContent).toBe("Assistant");
  });

  test("Telegram page draws its personal Telegram rows open", async () => {
    const view = open(makePerson("adult"), "/settings/notifications/telegram");
    expect(await view.findByText("Your Telegram chat id")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Telegram" })).toBeNull();
  });

  test("a child or teen has no blank Listening and playback menu row", async () => {
    for (const role of ["teen", "child"] as const) {
      const view = open(makePerson(role), "/settings/assistant");
      await waitFor(() => expect(where(view)).toBe("/settings/assistant"));
      expect(pageRow(view, "Listening and playback")).toBeNull();
      cleanup(); fixture?.restore(); fixture = null;
    }
  });

  test("the data page shows its memory view and no empty Developer tools tab", async () => {
    const view = open(makePerson("owner"), "/settings/privacy-memory/memories");
    expect(await view.findByRole("switch", { name: "Enrollment sounds" })).toBeTruthy();
    expect(view.queryByRole("tab", { name: "Developer tools" })).toBeNull();
    expect(where(view)).toBe("/settings/privacy-memory/memories");
  });

  test("privacy advanced exposes expert settings to owner and admin only", async () => {
    for (const role of ["owner", "admin"] as const) {
      const view = open(makePerson(role), "/settings/privacy-memory/advanced");
      expect(await view.findByText("Require PIN to unlock after inactivity")).toBeTruthy();
      cleanup(); fixture?.restore(); fixture = null;
    }
    for (const role of ["teen", "child"] as const) {
      const view = open(makePerson(role), "/settings/privacy-memory/advanced");
      await waitFor(() => expect(where(view)).toBe("/settings/privacy-memory"));
      expect(view.queryByText("Require PIN to unlock after inactivity")).toBeNull();
      cleanup(); fixture?.restore(); fixture = null;
    }
  });

  test("Backups area renders storage and all standalone management links", async () => {
    const view = open(makePerson("owner"), "/settings/system/storage");
    await waitFor(() => expect(where(view)).toBe("/settings/system/storage"));
    // Spec 0.1.415 renamed the storage section heading (it was "Storage for the whole home"); the section is now "Limits".
    expect(await view.findByRole("heading", { name: "Limits" })).toBeTruthy();
    for (const label of ["Backups", "Storage"]) expect(view.getByRole("link", { name: label })).toBeTruthy();
    cleanup();
    fixture?.restore();
    fixture = null;
    const maintenance = open(makePerson("owner"), "/settings/system/updates");
    await waitFor(() => expect(where(maintenance)).toBe("/settings/system/updates"));
    await waitFor(() => { for (const label of ["Updates", "Repairs", "Performance", "System health"]) expect(maintenance.getByRole("link", { name: label })).toBeTruthy(); });
  });

  test("People draws the users admin view, and People and safety carries the Family link", async () => {
    const view = open(makePerson("owner"), "/settings/people-safety/people");
    expect(await view.findByRole("heading", { name: "Users" })).toBeTruthy();
    view.unmount();
    const section = open(makePerson("owner"), "/settings/people-safety");
    await waitFor(() => expect(section.getAllByRole("link", { name: "Family" }).some((link) => link.getAttribute("href") === "/people")).toBe(true));
    expect(section.queryByRole("link", { name: "Users" })).toBeNull();
  });

  test("a dirty profile draft blocks a SettingsShell section change", async () => {
    const originalConfirm = window.confirm;
    window.confirm = mock(() => false);
    try {
      const view = open(makePerson("adult"), "/settings/account/profile");
      await waitFor(() => expect(view.getByLabelText("Name")).toBeTruthy());
      fireEvent.change(view.getByLabelText("Name"), { target: { value: "Changed" } });
      fireEvent.click(within(column(view)).getByRole("link", { name: "Look and ease" }));
      expect(window.confirm).toHaveBeenCalledWith("Leave without saving?");
      expect(where(view)).toBe("/settings/account/profile");
      expect(view.getByText("Unsaved changes.")).toBeTruthy();
    } finally {
      window.confirm = originalConfirm;
    }
  });

  test("the column title names the area with no back row or collapse controls; Cmd/Ctrl+B is inert", async () => {
    window.sessionStorage.setItem("maipai.settings.last-app-route", "/status?tab=system");
    const view = open(makePerson("adult"), "/settings/assistant/chat");
    expect(await view.findByRole("heading", { level: 2, name: "Settings" })).toBeTruthy();
    expect(view.queryByRole("link", { name: "Back to app" })).toBeNull();
    expect(view.queryByRole("button", { name: /settings sidebar/i })).toBeNull();
    const before = column(view).getAttribute("data-state");
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(column(view).getAttribute("data-state")).toBe(before);
    expect(within(column(view)).getByRole("link", { name: "Assistant" }).getAttribute("aria-current")).toBe("page");
    expect(view.getByRole("button", { name: /Open profile menu/ }).getAttribute("aria-current")).toBeNull();
  });
});

describe("what a band is shown", () => {
  test("a teen sees the chat photo switch but neither Show pictures in answers nor any household row", async () => {
    const view = open(makePerson("teen"), "/settings/assistant/chat");
    await waitFor(() => expect(view.getByText("Send photos in chat")).toBeTruthy());
    expect(view.queryByText("Show pictures in answers")).toBeNull();
    expect(view.queryByText("How a teen's replies are checked")).toBeNull();
    expect(rows(view)).not.toContain("Household chat");
  });

  test("a child sees safe search but not the chat card, Skills or Parental controls", async () => {
    const view = open(makePerson("child"), "/settings/assistant/chat", { hasChild: true });
    await waitFor(() => expect(view.getByText("Safe search level")).toBeTruthy());
    expect(view.queryByText("Send photos in chat")).toBeNull();
    expect(rows(view)).not.toContain("Skills");
    expect(rows(view)).not.toContain("Parental controls");
    view.unmount();
    const list = open(makePerson("child"), "/settings/assistant", { hasChild: true });
    await waitFor(() => expect(pageRow(list, "Chat")).toBeTruthy());
    expect(pageRow(list, "Skills")).toBeNull();
    expect(list.queryByRole("link", { name: "Parental controls" })).toBeNull();
  });

  test("Chat no longer carries link rows: Parental controls moved to the Family app in the rail (spec legacy map)", async () => {
    const withChild = open(makePerson("adult"), "/settings/assistant/chat", { hasChild: true });
    await waitFor(() => expect(withChild.getByText("Send photos in chat")).toBeTruthy());
    expect(withChild.queryByRole("link", { name: "Parental controls" })).toBeNull();
    cleanup();
    const without = open(makePerson("adult"), "/settings/assistant/chat", { hasChild: false });
    await waitFor(() => expect(without.getByText("Send photos in chat")).toBeTruthy());
    expect(without.queryByRole("link", { name: "Parental controls" })).toBeNull();
  });

  test("an adult sees the wake word device page only once its assets are installed", async () => {
    const without = open(makePerson("adult"), "/settings/assistant");
    await waitFor(() => expect(pageRow(without, "Voice")).toBeTruthy());
    expect(pageRow(without, "This device")).toBeNull();
    cleanup();
    fixture!.restore();
    fixture = null;
    const withAssets = open(makePerson("adult"), "/settings/assistant", { wakeword: true });
    await waitFor(() => expect(pageRow(withAssets, "This device")).toBeTruthy());
    expect(pageRow(withAssets, "Voice")).toBeTruthy();
    withAssets.unmount();
    const device = open(makePerson("adult"), "/settings/assistant/this-device", { wakeword: true });
    expect(await device.findByRole("switch", { name: "Wake word listening" })).toBeTruthy();
  });

  test("the Robot page is an adult's or admin's and only with a paired robot", async () => {
    const adult = open(makePerson("adult"), "/settings/assistant", { robots: true });
    await waitFor(() => expect(pageRow(adult, "Robot")).toBeTruthy());
    cleanup();
    fixture!.restore();
    fixture = null;
    const teen = open(makePerson("teen"), "/settings/assistant", { robots: true });
    await waitFor(() => expect(pageRow(teen, "Voice")).toBeTruthy());
    expect(pageRow(teen, "Robot")).toBeNull();
    teen.unmount();
    const direct = open(makePerson("teen"), "/settings/assistant/robot", { robots: true });
    await waitFor(() => expect(where(direct)).toBe("/settings/assistant"));
  });
});

describe("what the page asks for", () => {
  test("it reads the household scope for Home settings and only the viewer's settings when needed", async () => {
    const teen = open(makePerson("teen"), "/settings/notifications?tab=notifications");
    await waitFor(() => expect(teen.getByText("Show alerts on this device")).toBeTruthy());
    expect(fixture!.scopes.every((scope) => scope === "person:person-teen")).toBe(true);
    cleanup();
    fixture!.restore();
    for (const page of ["system", "people-safety/children", "people-safety/without-asking", "ai-media/videos", "ai-media/music", "connections/mail-calendar", "system/storage"]) {
      open(makePerson("owner"), `/settings/${page}`);
      await waitFor(() => expect(fixture!.scopes.some((scope) => scope.split("&")[0] === "household")).toBe(true));
      // What it may do without asking (and the connections page's own list) also lists the viewer's own written approval rules, so it reads their scope too.
      expect(fixture!.scopes.every((scope) => scope.split("&")[0] === "household" || ((page === "people-safety/without-asking" || page === "connections/mail-calendar") && scope === "person:person-owner"))).toBe(true);
      expect(fixture!.requests.some((r) => /scope=person%3A(?!person-owner)/.test(r))).toBe(false);
      cleanup();
      fixture!.restore();
      fixture = null;
    }
  });

  test("a #<key> deep link scrolls to the row and focuses its control", async () => {
    open(makePerson("adult"), "/settings/assistant/chat#chat.photo_uploads");
    await waitFor(() => {
      const row = document.body.querySelector('[data-setting-key="chat.photo_uploads"]');
      expect(row).toBeTruthy();
      expect(row!.contains(document.activeElement)).toBe(true);
    });
  });

  test("a search in the column lists matching rows under a section / card breadcrumb, and Escape clears it", async () => {
    const view = open(makePerson("adult"), "/settings/assistant/chat");
    await waitFor(() => expect(view.getByText("Send photos in chat")).toBeTruthy());
    fireEvent.change(view.getByRole("searchbox", { name: "Search" }), { target: { value: "safe" } });
    await waitFor(() => expect(where(view)).toContain("q=safe"));
    await waitFor(() => expect(view.getByText("Assistant / Search")).toBeTruthy());
    fireEvent.keyDown(view.getByRole("searchbox", { name: "Search" }), { key: "Escape" });
    await waitFor(() => expect(where(view)).not.toContain("q="));
  });

  test("a search with no match says so", async () => {
    const view = open(makePerson("adult"), "/settings/assistant/chat");
    await waitFor(() => expect(view.getByText("Send photos in chat")).toBeTruthy());
    fireEvent.change(view.getByRole("searchbox", { name: "Search" }), { target: { value: "zzzz-nothing" } });
    await waitFor(() => expect(view.getByText("No settings match that search.")).toBeTruthy());
  });
});

describe("the rail on a settings route (RULES S1 and S3)", () => {
  test("the main navigation renders on /settings/chat at 1440px", async () => {
    const view = open(makePerson("adult"), "/settings/assistant/chat", {}, 1440);
    const rail = view.getByRole("navigation", { name: "Primary navigation" });
    expect(rail.className).toContain("w-[var(--rail-width,56px)]");
    for (const label of ["Home", "Library", "Family"]) await waitFor(() => expect(view.getByRole("link", { name: label })).toBeTruthy());
    await waitFor(() => expect(within(rail).getByRole("link", { name: "Chat" })).toBeTruthy());
    expect(view.getByRole("button", { name: /Open profile menu for Adult/ })).toBeTruthy();
    await waitFor(() => expect(column(view)).toBeTruthy());
  });

  test("at 390px the menu button opens the same destinations in a drawer", async () => {
    const view = open(makePerson("adult"), "/settings/assistant", {}, 390);
    expect(view.queryByRole("navigation", { name: "Primary navigation" })).toBeNull();
    fireEvent.click(await view.findByRole("button", { name: "Open menu" }));
    const drawer = await view.findByRole("dialog");
    for (const label of ["Home", "Chat", "Library", "Family"]) await waitFor(() => expect(within(drawer).getByRole("link", { name: label })).toBeTruthy());
    expect(within(drawer).getByRole("button", { name: /Open profile menu for Adult/ })).toBeTruthy();
    await waitFor(() => expect(column(view)).toBeTruthy());
  });
});

describe("old URLs through the route", () => {
  test("/settings?tab=household&section=ai as an admin replaces to Home settings AI", async () => {
    const view = open(makePerson("admin"), "/settings?tab=household&section=ai");
    await waitFor(() => expect(where(view)).toBe("/settings/ai-media/models"));
  });

  test("/settings?tab=household as an adult opens the explanation with no household request", async () => {
    const view = open(makePerson("adult"), "/settings?tab=household&section=ai");
    await waitFor(() => expect(where(view)).toBe("/settings/ai-media/models"));
    expect(await view.findByText("An owner or admin sets this.")).toBeTruthy();
    expect(fixture!.scopes).not.toContain("household");
  });

  test("an old search link names a group and lands at its first key", async () => {
    const view = open(makePerson("owner"), "/settings?tab=household&section=household.search");
    await waitFor(() => expect(where(view)).toMatch(/^\/settings\/ai-media\/search#search\./));
  });

  test("/customize lands on Skills for an adult and on Chat settings for a child", async () => {
    const adult = open(makePerson("adult"), "/customize");
    await waitFor(() => expect(where(adult)).toBe("/settings/assistant/skills"));
    cleanup();
    fixture!.restore();
    const child = open(makePerson("child"), "/customize");
    await waitFor(() => expect(where(child)).toBe("/settings/assistant/chat"));
  });
});

describe("a package's own settings area", () => {
  const weatherKeys = [
    { key: "weather.places", scope: "person", selector: "location", range: { multiple: true, allow_current: false }, default: [], label: "Weather places", help: "Places saved for weather answers.", level: "basic", lives_in: "weather", honoured_by: ["home"] },
    { key: "weather.default_place", scope: "person", selector: "location", range: { multiple: false, allow_current: true }, default: "current", label: "Weather default place", help: "The place weather uses when you do not name one.", level: "basic", lives_in: "weather", honoured_by: ["home"] },
  ] as unknown as NonNullable<Parameters<typeof mockHome>[0]>["extraKeys"];
  const area = { id: "weather", title: "Weather", app: "/apps/weather", audience: { min_role: "child" }, groups: [{ label: "Weather", sections: ["places"] }], sections: [{ id: "places", label: "Places", icon: "map-pin", kind: "keys", cards: [{ label: "Places", group: "weather", scope: "person" }] }] };
  const apps = [{ package: "weather", page: "index", label: "Weather", icon: "cloud-sun", description: "", category: "Utilities", keywords: [], sections: [], to: "/apps/weather", incognito: "unaffected", settings_area: area }];

  test("/settings/weather opens the package area with the person's places and default as place pickers", async () => {
    const view = open(makePerson("adult"), "/settings/weather", { apps, extraKeys: weatherKeys, places: [{ id: "p1", kind: "place", name: "Cabin", scope: "person" }] });
    await waitFor(() => expect(where(view)).toBe("/settings/weather/places"));
    await waitFor(() => expect(view.getAllByText("Weather places").length).toBeGreaterThan(0));
    expect(view.queryByText("Not supported in this hub version yet.")).toBeNull();
    expect(view.getAllByText("Weather default place").length).toBeGreaterThan(0);
  });

  test("a child opens it too and sees the same two rows (their own list)", async () => {
    const view = open(makePerson("child"), "/settings/weather", { apps, extraKeys: weatherKeys });
    await waitFor(() => expect(where(view)).toBe("/settings/weather/places"));
    await waitFor(() => expect(view.getAllByText("Weather places").length).toBeGreaterThan(0));
    expect(fixture!.scopes.every((scope) => scope === "person:person-child")).toBe(true);
  });

  test("while the app list is loading the page waits; once it answers without that area it goes to Account", async () => {
    const view = open(makePerson("adult"), "/settings/nonesuch", { apps: [] });
    await waitFor(() => expect(where(view)).toContain("/settings/account/profile"));
  });

  test("the rail selection and the way back are the app the area belongs to", () => {
    expect(activeAppHref("/settings/weather/places", { weather: "/apps/weather" })).toBe("/apps/weather");
    expect(activeAppHref("/settings/assistant/chat", { weather: "/apps/weather" })).toBe("/chat");
  });
});
