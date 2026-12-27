// The AI and models page of Settings, the engine location setting (AI and media > Advanced) and the engine pairing (System > Stack admin): all inside
// the settings shell, so the person never leaves it. The engines console itself is the Stack admin's now.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { SettingsAreaPage } from "@/shell/pages/settings/SettingsAreaPage";
import { SETTINGS_VIEWS } from "@/shell/pages/settings/settingsViews";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import type { Roster } from "@/lib/api";

let fixture: HomeFixture | null = null;
const realFetch = globalThis.fetch;

function open(person: Roster, url: string) {
  fixture = mockHome();
  const settingsFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = (typeof input === "string" ? input : input.toString()).split("?")[0]!;
    const json = (body: unknown) => Promise.resolve(Response.json(body));
    if (path.endsWith("/api/engine-link/credentials")) return json({ paired: false });
    if (path.endsWith("/api/engines/health")) return json({ configured: false, health: [] });
    if (path.endsWith("/api/engines")) return json({ configured: false, roles: [], engines: [], budget: null });
    if (path.endsWith("/api/host/hardware")) return json({ platform: "darwin", totalRamGb: 24, cpuCount: 14, isAppleSilicon: true, unifiedMemoryGb: 24, cudaDevices: [] });
    if (path.includes("/api/host/models")) return json(path.endsWith("/selection") ? { modelId: null } : []);
    if (path.includes("/api/host/engine/status")) return json({ kind: "none", modelId: null, pid: null, startedAt: null });
    return settingsFetch(input, init);
  }) as typeof fetch;
  const restoreSettings = fixture.restore;
  fixture.restore = () => { restoreSettings(); globalThis.fetch = realFetch; };
  const view = renderWithQueryClient(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="settings/:section?/:detailId?/:subId?" element={<SettingsAreaPage person={person} onPersonChange={() => {}} />} />
      </Routes>
    </MemoryRouter>,
  );
  return Object.assign(view, within(document.body));
}

afterEach(() => {
  cleanup();
  fixture?.restore();
  fixture = null;
});

describe("AI and models, engine location and pairing in the settings shell", () => {
  test("Models shows the feature cards inside the shell; the engine link is not on it", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media/models");
    // STACK-MODELS-HOME-01: the shared page draws one card per feature from the Stack's choices (the kit's seeded Stack stands in here).
    expect(await view.findByTestId("feature-chat")).toBeTruthy();
    expect(view.queryByRole("heading", { name: "Needs attention" })).toBeNull();
    expect(view.queryByText("Engine computer link")).toBeNull();
    // Still the settings shell: the area's own section list is on the page.
    expect(view.getAllByRole("link", { name: "AI and media" }).some((link) => link.closest('[data-slot="settings-column"]'))).toBe(true);
  });

  test("the old Stack admin card is gone from the Models page (the link lives on System)", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media/models");
    await view.findByTestId("feature-chat");
    expect(view.queryByTestId("extra-stack-admin")).toBeNull();
  });

  test("a teen is sent to their own settings and never sees the Models page (UNSEEN-01)", async () => {
    const view = open(makePerson("teen"), "/settings/ai-media/models");
    await waitFor(() => expect(view.queryByTestId("ai-features")).toBeNull());
    expect(view.queryByTestId("feature-chat")).toBeNull();
  });

  test("Voices keeps the Hugging Face token", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media/voices");
    expect(await view.findByText("Hugging Face token (for voice cloning)")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Free up space" })).toBeNull();
  });

  test("Advanced keeps the engine location setting available", async () => {
    const view = open(makePerson("owner"), "/settings/ai-media/advanced");
    const where = await view.findByRole("combobox", { name: "Where the engine runs" });
    expect((where as HTMLButtonElement).disabled).toBe(false);
  });

  test("the pairing wizard opens from the Stack admin page without a selection first, on step 1 of 5", async () => {
    const view = open(makePerson("admin"), "/settings/system/stack-admin");
    expect(await view.findByText("Engine computer link")).toBeTruthy();
    fireEvent.click(await view.findByRole("button", { name: "Pair engine computer" }));
    expect(await view.findByText("Step 1 of 5: Where the engine runs")).toBeTruthy();
  });
});

describe("the user list is ready for the People section", () => {
  test("home.users_admin is a registered view (the spec names it for People in the commons order)", () => {
    expect(SETTINGS_VIEWS["home.users_admin"]).toBeDefined();
  });
});
