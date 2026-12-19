import { afterEach, beforeEach, expect, test } from "bun:test";
import { cleanup, render, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { BrowserPage } from "./BrowserPage";

const original = globalThis.fetch;
beforeEach(() => { globalThis.fetch = (async () => Response.json({ sessions: [], routes: [], default: { route: "direct", state: "direct" }, profiles: [] })) as unknown as typeof fetch; });
afterEach(() => { cleanup(); globalThis.fetch = original; });
const screen = within(document.body);

test("an adult who may not start a session sees no New tab, and the alert's session param is accepted", async () => {
  render(<MemoryRouter initialEntries={["/browser?session=agent-sess1234"]}><BrowserPage canCreate={false} /></MemoryRouter>);
  expect(await screen.findByText(/Starting one is for the owner or an admin/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();
});

test("an owner or admin still gets New tab", async () => {
  render(<MemoryRouter initialEntries={["/browser"]}><BrowserPage /></MemoryRouter>);
  expect(await screen.findByRole("button", { name: "New tab" })).toBeTruthy();
});
