// Settings has no copy of the Stack's menu (settings redesign, section 3): models and styles are pages of AI and media, and running the engine
// computer is the Stack admin's job, behind one page of System. Everyone but an adult owner or admin is refused all of it, with nothing asked of the
// Stack; the Styles page draws only what the server sent.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { SettingsAreaPage } from "@/shell/pages/settings/SettingsAreaPage";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import { STACK_SCREENS } from "@/apps/settings/stack/stackScreens";
import type { Roster } from "@/lib/api";

let fixture: HomeFixture | null = null;
const realFetch = globalThis.fetch;
let adminLink: Record<string, unknown> | null = null;
let loras: unknown = { loras: [], trash_days: 30 };

function Where() { const { pathname, search } = useLocation(); return <output data-testid="where">{pathname}{search}</output>; }

function open(person: Roster, url: string, home: Parameters<typeof mockHome>[0] = {}) {
  fixture = mockHome(home);
  const settingsFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = (typeof input === "string" ? input : input.toString()).split("?")[0]!;
    const json = (body: unknown) => Promise.resolve(Response.json(body));
    if (path.endsWith("/api/engine-link/credentials")) return json({ paired: false });
    if (adminLink && path.endsWith("/api/ai/stack/admin-link")) return json(adminLink);
    if (path === "/api/loras/stack") return json(loras);
    if (path === "/api/loras/stack/sources") return json({ sources: [] });
    if (path.endsWith("/api/plugins/stats")) return json({ total: 0, fallthroughRate: null, byCommand: [] });
    return settingsFetch(input, init);
  }) as typeof fetch;
  const restoreSettings = fixture.restore;
  fixture.restore = () => { restoreSettings(); globalThis.fetch = realFetch; };
  const view = renderWithQueryClient(
    <MemoryRouter initialEntries={[url]}>
      <Where />
      <Routes><Route path="settings/:section?/:detailId?/:subId?" element={<SettingsAreaPage person={person} onPersonChange={() => {}} />} /></Routes>
    </MemoryRouter>,
  );
  return Object.assign(view, within(document.body));
}
const where = (view: ReturnType<typeof open>) => view.getByTestId("where").textContent;

afterEach(() => { cleanup(); fixture?.restore(); fixture = null; loras = { loras: [], trash_days: 30 }; adminLink = null; });

const STACK_REQUEST = /\/api\/(ai\/stack|loras\/stack|stack\/|engine-link|engines)/;
const OLD_URLS = ["", "?tab=general", "?tab=models", "?tab=engines", "?tab=styles", "?tab=monitor", "?tab=maintain"].map((query) => `/settings/stack${query}`);

describe("the Stack's pages are for an adult owner or admin only", () => {
  const refused: Array<[string, Roster["role"]]> = [["a child", "child"], ["a teen", "teen"], ["a guest", "guest"], ["a non-admin adult", "adult"]];

  test.each(refused)("%s reaches no Stack page and nothing is asked of the Stack", async (_name, role) => {
    for (const url of ["/settings/system/stack-admin", "/settings/ai-media/models", ...OLD_URLS]) {
      const view = open(makePerson(role), url);
      // A child, teen or guest is sent to their own settings without a word; a non-admin adult sees the one plain sentence.
      // The old Monitor tab is the Status page now, which everyone has.
      if (url.endsWith("tab=monitor")) await waitFor(() => expect(where(view)).toBe("/status"));
      else if (role === "adult") expect(await view.findByText("An owner or admin sets this.")).toBeTruthy();
      else await waitFor(() => expect(where(view)).toBe("/settings/account/profile"));
      expect(view.queryByRole("link", { name: "Open the Stack admin sign-in page" })).toBeNull();
      expect(view.queryByText("Engine computer link")).toBeNull();
      expect(view.queryByTestId("feature-chat")).toBeNull();
      for (const screen of STACK_SCREENS) expect(view.queryByTestId(`stack-screen-${screen.id}`)).toBeNull();
      expect(fixture!.requests.filter((request) => STACK_REQUEST.test(request))).toEqual([]);
      cleanup(); fixture!.restore(); fixture = null;
    }
  });

  test("an owner and an admin see both pages", async () => {
    for (const role of ["owner", "admin"] as const) {
      const admin = open(makePerson(role), "/settings/system/stack-admin");
      expect(await admin.findByRole("link", { name: "Open the Stack admin sign-in page" })).toBeTruthy();
      expect(await admin.findByText("Engine computer link")).toBeTruthy();
      cleanup(); fixture!.restore(); fixture = null;
      const models = open(makePerson(role), "/settings/ai-media/models");
      expect(await models.findByTestId("feature-chat")).toBeTruthy();
      cleanup(); fixture!.restore(); fixture = null;
    }
  });
});

describe("the stubs", () => {
  test("Models adds a stub for the Models screen that has no page yet (Modes) and none for Engines", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media/models");
    expect(await view.findByTestId("stack-screen-modes")).toBeTruthy();
    expect(view.queryByTestId("stack-screen-engines")).toBeNull();
  });
});

describe("the Stack not answering", () => {
  test("the Models page shows the Stack's sentence instead of the models", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media/models", { stackGeneral: { where: "this_computer", reachable: false, version: null, problems: null, reason: "The engine isn't answering. Check that the engine is running, then try again." } });
    expect(await view.findByText("The engine isn't answering. Check that the engine is running, then try again.")).toBeTruthy();
    expect(view.queryByTestId("feature-chat")).toBeNull();
  });
});

describe("System: the Stack admin link", () => {
  test("shows a working link to the Stack admin sign-in on the computer that runs it", async () => {
    const view = open(makePerson("owner"), "/settings/system/stack-admin");
    expect((await view.findByRole("link", { name: "Open the Stack admin sign-in page" })).getAttribute("href")).toBe("http://127.0.0.1:8770/admin/");
  });
  test("from another device it uses the Tailscale address the Stack reports", async () => {
    adminLink = { local_url: "http://127.0.0.1:8770/admin/", remote_url: "http://100.64.0.9:8770/admin/", reason: null };
    const view = open(makePerson("owner"), "/settings/system/stack-admin");
    const link = await view.findByRole("link", { name: "Open the Stack admin sign-in page" });
    expect(link.getAttribute("href")).toMatch(/^http:\/\/(127\.0\.0\.1|100\.64\.0\.9):8770\/admin\/$/);
  });
  test("a Stack that lists the tailnet address makes the link work from any computer, with no same-computer warning", async () => {
    adminLink = { local_url: "http://127.0.0.1:8770/admin/", remote_url: "http://100.64.0.9:8770/admin/", reason: null, remote_state: "listening", can_turn_on: false };
    const view = open(makePerson("owner"), "/settings/system/stack-admin");
    await view.findByRole("link", { name: "Open the Stack admin sign-in page" });
    expect(view.queryByText(/only on the computer|same computer/i)).toBeNull();
  });
  test("with the setting on but the Stack not restarted yet it says restart pending in words, not a bare dead button", async () => {
    adminLink = { local_url: null, remote_url: null, reason: "The setting is on and takes effect when the Stack restarts. Restart the Stack, then this link works from any computer on your tailnet.", remote_state: "restart_pending", can_turn_on: false };
    const view = open(makePerson("owner"), "/settings/system/stack-admin");
    expect(await view.findByText(/takes effect when the Stack restarts/)).toBeTruthy();
    expect((view.getByRole("button", { name: "Open the Stack admin sign-in page" }) as HTMLButtonElement).disabled).toBe(true);
    expect(view.queryByRole("button", { name: "Turn on admin page over Tailscale" })).toBeNull();
  });
  test("with the setting off it offers one button that turns it on, then shows restart pending", async () => {
    adminLink = { local_url: null, remote_url: null, reason: "Turn on \"Admin page over Tailscale\" to open the admin page from another computer.", remote_state: "off", can_turn_on: true };
    const view = open(makePerson("owner"), "/settings/system/stack-admin");
    const turnOnCalls: string[] = [];
    const wrapped = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const path = (typeof input === "string" ? input : input.toString()).split("?")[0]!;
      if (path.endsWith("/api/ai/stack/admin-link/turn-on")) {
        turnOnCalls.push(init?.method ?? "GET");
        adminLink = { local_url: null, remote_url: null, reason: "The setting is on and takes effect when the Stack restarts.", remote_state: "restart_pending", can_turn_on: false };
        return Promise.resolve(Response.json(adminLink));
      }
      return wrapped(input, init);
    }) as typeof fetch;
    fireEvent.click(await view.findByRole("button", { name: "Turn on admin page over Tailscale" }));
    expect(await view.findByText("The setting is on and takes effect when the Stack restarts.")).toBeTruthy();
    expect(turnOnCalls).toEqual(["POST"]);
    expect(view.queryByRole("button", { name: "Turn on admin page over Tailscale" })).toBeNull();
  });
});

describe("Styles", () => {
  test("with the adult lock closed the tab draws one locked tile and no adult-only name", async () => {
    loras = { loras: [{ locked: true }], trash_days: 30 };
    const view = open(makePerson("owner"), "/settings/ai-media/pictures");
    expect(await view.findByTestId("styles-tab")).toBeTruthy();
    expect(view.queryByText(/Zebraquill/)).toBeNull();
    expect(await view.findByText("Adult-only styles")).toBeTruthy();
  });
});

describe("the old addresses", () => {
  test.each([
    ["/settings/ai", "/settings/ai-media/models"], ["/settings/ai?tab=overview", "/settings/ai-media/models"], ["/settings/ai?tab=engines", "/settings/ai-media/models"],
    ["/settings/ai?tab=advanced", "/settings/ai-media/coding"], ["/settings/ai?tab=coding", "/settings/ai-media/coding"], ["/settings/media?tab=styles", "/settings/ai-media/pictures"],
    ["/settings/stack", "/settings/ai-media/models"], ["/settings/stack?tab=maintain", "/settings/system/stack-admin"],
  ])("%s goes to %s", async (from, to) => {
    const view = open(makePerson("owner"), from);
    await waitFor(() => expect(where(view)).toBe(to));
  });
});

test.each([["stack-connections", "/api/connections/stack/"], ["stack-notifications", "/api/stack/relay/"]])("Connections, %s draws the Stack's own screen over Home's relay for an admin only", async (page, prefix) => {
  const admin = open(makePerson("admin"), `/settings/connections/${page}`);
  await waitFor(() => expect(fixture!.requests.some((request) => request.includes(prefix))).toBe(true));
  admin.unmount();
  fixture!.restore();
  const adult = open(makePerson("adult"), `/settings/connections/${page}`);
  expect(await adult.findByText("An owner or admin sets this.")).toBeTruthy();
  expect(fixture!.requests.some((request) => request.includes(prefix))).toBe(false);
});
