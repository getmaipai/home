import { afterEach, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { SettingsHomePage } from "@/shell/pages/settings/SettingsHomePage";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";

let fixture: HomeFixture | null = null;
afterEach(() => { cleanup(); fixture?.restore(); fixture = null; });

function open(role: "adult" | "teen" | "child", codingOn: boolean) {
  fixture = mockHome({ codingAccess: codingOn });
  const view = renderWithQueryClient(<MemoryRouter initialEntries={["/settings"]}><Routes><Route path="settings" element={<SettingsHomePage person={makePerson(role)} />} /></Routes></MemoryRouter>);
  return { view, requests: fixture.requests };
}

test("a coding-on adult sees Accounts and Usage links on the Settings home", async () => {
  const { view } = open("adult", true);
  await waitFor(() => expect(view.getAllByRole("link", { name: "Usage" }).length).toBeGreaterThan(0));
  expect(view.getAllByRole("link", { name: "Accounts" })[0]!.getAttribute("href")).toBe("/settings/agent-accounts");
});

test("a coding-off adult sees neither link", async () => {
  const { view } = open("adult", false);
  await waitFor(() => expect(view.getAllByRole("link", { name: "Profile" }).length).toBeGreaterThan(0));
  expect(view.queryByRole("link", { name: "Usage" })).toBeNull();
  expect(view.queryByRole("link", { name: "Accounts" })).toBeNull();
});

test("a child sees neither link and makes no coding-access read", async () => {
  const { view, requests } = open("child", true);
  await waitFor(() => expect(view.getAllByRole("link", { name: "Profile" }).length).toBeGreaterThan(0));
  expect(view.queryByRole("link", { name: "Usage" })).toBeNull();
  expect(view.queryByRole("link", { name: "Accounts" })).toBeNull();
  expect(requests.some((request) => request.endsWith("/api/settings/coding-access"))).toBe(false);
});
