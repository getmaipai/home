// The approvals inbox (the Activity page) and the Scheduled page are reached from the shell.
// Shares its harness with LEFTNAV-APPS-01: package apps in the left rail. The hub's list (role, age band, surface and Incognito already
// applied) feeds a pinned section and an "All apps" page; Weather's manifest pins it by default; a person's own
// saved pins always win.
// UI-SPEED-05: Home and Chat are their own chunks now; loaded here up front so a test never waits on a chunk.
import "@/shell/pages/ChatPage";
import "@/shell/pages/DashboardPage";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes as RouterRoutes } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { Routes } from "@/shell/Routes";
import { mockHome, makePerson, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import type { AppRow } from "@/lib/api";

const base: AppRow = { package: "weather", page: "index", label: "Weather", icon: "cloud-sun", description: "Forecasts.", category: "Utilities", keywords: [], sections: [], to: "/apps/weather", incognito: "unaffected", pinned_by_default: true, pin_order: 10 };
const notes: AppRow = { ...base, package: "notes", label: "Notes", icon: "calendar", to: "/apps/notes", pinned_by_default: undefined, pin_order: undefined };

const originalMatchMedia = window.matchMedia;
const originalWidth = window.innerWidth;
let home: HomeFixture;
let rows: AppRow[];
let baseFetch: typeof fetch;

let waiting = 0;
function start(pinnedApps?: string[]) {
  home = mockHome({ pinnedApps });
  baseFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/activity")) return Promise.resolve(Response.json({ items: Array.from({ length: waiting }, (_, n) => ({ id: `ask-${n}`, source: "job", kind: "chat_ask", state: "waiting", title: "Send the message?", line: null, percent: null, href: "/chat/c1", conversationId: "c1", startedAt: "2026-12-21T10:00:00Z", finishedAt: null })), seenAt: null, dot: waiting ? "attention" : "none" }));
    if (url.endsWith("/api/errands/errand-one")) return Promise.resolve(Response.json({ id: "errand-one", goal: "Find a quiet kettle", status: "working", step: "look", plan: null, plan_progress: null, result: null, question: null, choices: [], sources: [], link: null, error: null, call_sheet: null, created_at: "2026-12-21T10:00:00Z", companion_id: null }));
    if (url.startsWith("/api/apps")) return Promise.resolve(Response.json(rows));
    if (url.endsWith("/api/lists")) return Promise.resolve(Response.json([]));
    if (url.endsWith("/api/coming-up")) return Promise.resolve(Response.json([]));
    if (url.endsWith("/api/alarms")) return Promise.resolve(Response.json([]));
    return baseFetch(input, init);
  }) as typeof fetch;
}

function open(path = "/", width = 1440) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  window.matchMedia = ((query: string) => ({ matches: query.includes("639.98") ? width < 640 : query.includes("max-width") && width <= 768, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia;
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ToastProvider><TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <RouterRoutes><Route path="/*" element={<Routes person={makePerson("owner")} onSignedIn={() => {}} />} /></RouterRoutes>
        </MemoryRouter>
      </TooltipProvider></ToastProvider>
    </QueryClientProvider>,
  );
}
const rail = (view: ReturnType<typeof open>) => within(view.container.querySelector('nav[aria-label="Primary navigation"]') as HTMLElement);

beforeEach(() => { rows = [base, notes]; });
afterEach(() => {
  cleanup();
  globalThis.fetch = baseFetch;
  home.restore();
  window.matchMedia = originalMatchMedia;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
});

describe("reaching the inbox and Scheduled", () => {
  test("a waiting approval puts Activity with its count in the rail, even when the person never starred it", async () => {
    waiting = 2;
    start(["/apps/notes"]);
    const view = open();
    await rail(view).findByRole("link", { name: "Notes" });
    await waitFor(() => expect(rail(view).getByRole("link", { name: /Activity/ }).getAttribute("href")).toBe("/activity"));
    await waitFor(() => expect(rail(view).getByRole("link", { name: /Activity/ }).outerHTML).toContain(">2<"));
  });

  test("with nothing waiting and no star, the rail stays as the person left it", async () => {
    waiting = 0;
    start(["/apps/notes"]);
    const view = open();
    await rail(view).findByRole("link", { name: "Notes" });
    expect(rail(view).queryByRole("link", { name: /Activity/ })).toBeNull();
  });

  test("Scheduled is on the All apps page", async () => {
    waiting = 0;
    start([]);
    const view = open();
    fireEvent.click(await rail(view).findByRole("link", { name: "All apps" }));
    fireEvent.click(await view.findByRole("button", { name: "Scheduled" }));
    expect(await view.findByRole("heading", { name: "Scheduled" })).toBeTruthy();
  });

  test("the owner can open a task page from the shell", async () => {
    waiting = 0;
    start([]);
    const view = open("/activity/tasks/errand-one");
    expect(await view.findByRole("heading", { name: "Find a quiet kettle" })).toBeTruthy();
  });

  test("an older task link under reminders opens the same task page", async () => {
    waiting = 0;
    start([]);
    const view = open("/reminders/tasks/errand-one");
    expect(await view.findByRole("heading", { name: "Find a quiet kettle" })).toBeTruthy();
  });
});
