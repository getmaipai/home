// UI-SPEED-03: opening a Settings page keeps the menu column on screen while its data loads; the whole shell is never swapped for a spinner.
import { afterEach, expect, test } from "bun:test";
import { cleanup, findByText, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { SettingsAreaPage } from "@/shell/pages/settings/SettingsAreaPage";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import { readSettingsLayout, rememberSettingsLayout } from "@/shell/pages/settings/settingsLayoutMemory";

const originalMatchMedia = window.matchMedia;
const originalWidth = window.innerWidth;
let fixture: HomeFixture | null = null;
afterEach(() => {
  cleanup(); fixture?.restore(); fixture = null; localStorage.clear();
  window.matchMedia = originalMatchMedia;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
});

function desktop() {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia;
}

/** Opens a Settings page with the hub's answers to `held` waiting until `release()`. */
function openHeld(held: string, home: Parameters<typeof mockHome>[0] = {}, path = "/settings/account/profile") {
  desktop();
  fixture = mockHome(home);
  const answered = globalThis.fetch;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => String(input).includes(held) ? gate.then(() => answered(input, init)) : answered(input, init)) as typeof fetch;
  const person = makePerson("owner");
  renderWithQueryClient(<MemoryRouter initialEntries={[path]}><Routes><Route path="settings/:section?/:detailId?/:subId?" element={<SettingsAreaPage person={person} onPersonChange={() => {}} />} /></Routes></MemoryRouter>);
  return { release, person };
}
const column = () => document.body.querySelector('[data-slot="settings-content"]');

test("the shell and its menu column are drawn while the settings list is still loading", async () => {
  const { release } = openHeld("/api/settings/registry");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(column()).toBeTruthy();
  expect(document.body.querySelector('[data-slot="settings-page-loading"]')).toBeTruthy();
  release();
  await findByText(document.body, "Signed-in devices");
  expect(document.body.querySelector('[data-slot="settings-page-loading"]')).toBeNull();
  expect(column()).toBeTruthy();
});

test("a later visit draws the page from last time's capabilities while they are read again", async () => {
  const person = makePerson("owner");
  rememberSettingsLayout(person.id, { capabilities: ["robots.enabled"] });
  const { release } = openHeld("/api/settings/capabilities", { robots: true });
  await waitFor(() => expect(column()).toBeTruthy());
  await waitFor(() => expect(document.body.querySelector('[data-slot="settings-page-loading"]')).toBeNull());
  release();
  await waitFor(() => expect(readSettingsLayout(person.id)?.capabilities).toContain("robot.paired"));
});

test("a section that lists its own pages draws no loading rows above them (UI-SPEED-03)", async () => {
  const { release } = openHeld("/api/settings/registry", {}, "/settings/account");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(column()).toBeTruthy();
  expect(document.body.querySelector('[data-slot="settings-page-loading"] [data-slot="skeleton"]')).toBeNull();
  release();
});
