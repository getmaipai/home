import { afterEach, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { SettingsHomePage } from "@/shell/pages/settings/SettingsHomePage";
import { SettingsAreaPage } from "@/shell/pages/settings/SettingsAreaPage";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";

let fixture: HomeFixture | null = null;
afterEach(() => { cleanup(); fixture?.restore(); fixture = null; });

function open(role: "adult" | "teen" | "child", codingOn: boolean) {
  fixture = mockHome({ codingAccess: codingOn });
  const view = renderWithQueryClient(<MemoryRouter initialEntries={["/settings/account"]}><Routes><Route path="settings/:section?/:detailId?/:subId?" element={<SettingsAreaPage person={makePerson(role)} onPersonChange={() => {}} />} /></Routes></MemoryRouter>);
  return { view };
}
const page = (view: ReturnType<typeof open>["view"], name: string) => view.queryByRole("button", { name: new RegExp(`^${name}`) });

test("a coding-on adult sees the Agent accounts and Agent usage pages under Account", async () => {
  const { view } = open("adult", true);
  await waitFor(() => expect(page(view, "Agent usage")).toBeTruthy());
  expect(page(view, "Agent accounts")).toBeTruthy();
});

test("a coding-off adult sees neither page", async () => {
  const { view } = open("adult", false);
  await waitFor(() => expect(page(view, "Profile")).toBeTruthy());
  expect(page(view, "Agent usage")).toBeNull();
  expect(page(view, "Agent accounts")).toBeNull();
});

test("a child sees neither page", async () => {
  const { view } = open("child", true);
  await waitFor(() => expect(page(view, "Profile")).toBeTruthy());
  expect(page(view, "Agent usage")).toBeNull();
  expect(page(view, "Agent accounts")).toBeNull();
});

test("the Settings home makes no coding-access read for a child", async () => {
  fixture = mockHome({ codingAccess: true });
  const view = renderWithQueryClient(<MemoryRouter initialEntries={["/settings"]}><Routes><Route path="settings" element={<SettingsHomePage person={makePerson("child")} />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(view.getAllByRole("link", { name: "Account" }).length).toBeGreaterThan(0));
  expect(fixture.requests.some((r) => r.includes("/api/settings/coding-access"))).toBe(false);
});
