// UI-SPEED-03: what arrives late on the Settings overview must not push the menu groups down.
import { afterEach, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { renderWithQueryClient } from "../../../../tests/renderWithQueryClient";
import { SettingsHomePage } from "@/shell/pages/settings/SettingsHomePage";
import { makePerson, mockHome, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import { readSettingsLayout, rememberSettingsLayout } from "@/shell/pages/settings/settingsLayoutMemory";

let fixture: HomeFixture | null = null;
afterEach(() => { cleanup(); fixture?.restore(); fixture = null; localStorage.clear(); });

const item = (n: number) => ({ id: `attention-${n}`, kind: "missing" as const, area: "search", title: `Attention item ${n}`, line: "Needs a fix.", action: { label: "Open Repairs", href: "/settings/search" } });

/** The hub's attention answer waits until `release()` is called. */
function openHeld(items: ReturnType<typeof item>[]) {
  fixture = mockHome({ attention: { items, areas: { account: { state: "ok", summary: "Signed in" } } } });
  const answered = globalThis.fetch;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => String(input).includes("/api/settings/attention") ? gate.then(() => answered(input, init)) : answered(input, init)) as typeof fetch;
  const person = makePerson("owner");
  const view = renderWithQueryClient(<MemoryRouter initialEntries={["/settings"]}><Routes><Route path="settings" element={<SettingsHomePage person={person} />} /></Routes></MemoryRouter>);
  return { view, release, person };
}

test("a first visit draws the menu groups only once the warnings above them are known", async () => {
  const { view, release } = openHeld([item(1), item(2)]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.body.querySelector('[data-slot="settings-overview-loading"]')).toBeTruthy();
  expect(view.queryByText(/Needs attention/)).toBeNull();
  release();
  expect(await view.findByText("Attention item 2")).toBeTruthy();
  expect(document.body.querySelector('[data-slot="settings-overview-loading"]')).toBeNull();
});

test("a later visit draws the groups at once, with room kept for as many warnings as last time", async () => {
  const person = makePerson("owner");
  rememberSettingsLayout(person.id, { attention: { count: 2, described: ["account"] } });
  const { view, release } = openHeld([item(1), item(2)]);
  await waitFor(() => expect(document.body.querySelectorAll('[data-slot="attention-placeholder"]').length).toBe(2));
  expect(document.body.querySelector('[data-slot="settings-overview-loading"]')).toBeNull();
  expect(document.body.querySelectorAll('[data-slot="summary-placeholder"]').length).toBe(1);
  release();
  expect(await view.findByText("Attention item 2")).toBeTruthy();
  expect(document.body.querySelectorAll('[data-slot="attention-placeholder"]').length).toBe(0);
});

test("what the overview showed is remembered for the next visit", async () => {
  const { view, release, person } = openHeld([item(1), item(2), item(3), item(4)]);
  release();
  expect(await view.findByText("Attention item 3")).toBeTruthy();
  await waitFor(() => expect(readSettingsLayout(person.id)?.attention).toEqual({ count: 3, described: ["account"] }));
});
