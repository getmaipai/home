// STEER-02: approval cards waiting on a person are counted on the Activity entry in the rail, through the real shell.
// UI-SPEED-05: Home and Chat are their own chunks now; loaded here up front so a test never waits on a chunk.
import "@/shell/pages/ChatPage";
import "@/shell/pages/DashboardPage";
import { afterEach, describe, expect, test } from "bun:test";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes as RouterRoutes } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { Routes } from "@/shell/Routes";
import { mockHome, makePerson, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";

const originalMatchMedia = window.matchMedia;
let home: HomeFixture;
let baseFetch: typeof fetch;

const card = (id: string, state: string) => ({ id, kind: "chat_ask", state, title: "Install Chess", detail: "", href: null, at: "2026-01-01T00:00:00.000Z" });

function start(items: unknown[]) {
  home = mockHome({ pinnedApps: ["/activity"] });
  baseFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/settings?scope=")) {
      return baseFetch(input, init).then(async (response) => {
        const settings = await response.json() as Array<Record<string, unknown>>;
        return Response.json(settings.map((entry) => entry.key === "ui.rail_expanded" ? { ...entry, value: true, source: "user" } : entry));
      });
    }
    if (url.startsWith("/api/apps")) return Promise.resolve(Response.json([]));
    if (url.endsWith("/api/jobs")) return Promise.resolve(Response.json([]));
    if (url.endsWith("/api/activity")) return Promise.resolve(Response.json({ items, seenAt: null, dot: items.length ? "attention" : "none" }));
    if (url.endsWith("/api/lists") || url.endsWith("/api/coming-up") || url.endsWith("/api/alarms")) return Promise.resolve(Response.json([]));
    return baseFetch(input, init);
  }) as typeof fetch;
}

function open() {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia;
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ToastProvider><TooltipProvider>
        <MemoryRouter initialEntries={["/"]}>
          <RouterRoutes><Route path="/*" element={<Routes person={makePerson("owner")} onSignedIn={() => {}} />} /></RouterRoutes>
        </MemoryRouter>
      </TooltipProvider></ToastProvider>
    </QueryClientProvider>,
  );
}
const rail = (view: ReturnType<typeof open>) => within(view.container.querySelector('nav[aria-label="Primary navigation"]') as HTMLElement);

afterEach(() => {
  cleanup();
  globalThis.fetch = baseFetch;
  home.restore();
  window.matchMedia = originalMatchMedia;
});

describe("approvals waiting on you, counted on the rail", () => {
  test("two waiting approval cards put a labeled 2 on the Activity entry; a settled one is not counted", async () => {
    start([card("a", "waiting"), card("b", "waiting"), card("c", "answered")]);
    const view = open();
    const link = await rail(view).findByRole("link", { name: /2 approvals waiting/ });
    expect(link.getAttribute("href")).toBe("/activity");
    expect(link.querySelector("[data-slot=app-rail-count]")?.textContent).toBe("2");
  });

  test("with nothing waiting there is no count", async () => {
    start([card("c", "answered")]);
    const view = open();
    const link = await rail(view).findByRole("link", { name: /Activity/ });
    await waitFor(() => expect(link.getAttribute("aria-label")).toContain("needs a look"));
    expect(link.getAttribute("aria-label")).not.toMatch(/approvals? waiting/);
    expect(link.querySelector("[data-slot=app-rail-count]")).toBeNull();
  });
});
