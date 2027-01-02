// MEM-08: Memories is an app of its own (/memory), one tap from the rail or All apps, not a tab inside Settings.
// UI-SPEED-05: Home and Chat are their own chunks now; loaded here up front so a test never waits on a chunk.
import "@/shell/pages/ChatPage";
import "@/shell/pages/DashboardPage";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes as RouterRoutes, useLocation } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { Routes } from "@/shell/Routes";
import { mockHome, makePerson, type HomeFixture } from "@/shell/pages/settings/settingsTestKit";
import { stubMatchMedia } from "../../tests/stubMatchMedia";

const record = { id: "m1", text: "Likes oat milk", status: "active", category: "preference", scope: "person", created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z" };
let home: HomeFixture;
let baseFetch: typeof fetch;

function start(pinnedApps?: string[]) {
  home = mockHome({ pinnedApps });
  baseFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/apps")) return Promise.resolve(Response.json([]));
    if (url.startsWith("/api/memory/page")) return Promise.resolve(Response.json({ records: [record], total: 1, next_cursor: null }));
    return baseFetch(input, init);
  }) as typeof fetch;
}
const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname}{l.search}</output>; };
function open(role: Parameters<typeof makePerson>[0], path: string) {
  stubMatchMedia({ "(min-width: 1024px)": true });
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ToastProvider><TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <Where />
          <RouterRoutes><Route path="/*" element={<Routes person={makePerson(role)} onSignedIn={() => {}} />} /></RouterRoutes>
        </MemoryRouter>
      </TooltipProvider></ToastProvider>
    </QueryClientProvider>,
  );
}
const rail = (view: ReturnType<typeof open>) => within(view.container.querySelector('nav[aria-label="Primary navigation"]') as HTMLElement);

beforeEach(() => start());
afterEach(() => { cleanup(); globalThis.fetch = baseFetch; home.restore(); });

describe("Memories as an app", () => {
  test("an adult sees Memories on All apps and in the rail once starred, and it opens the Memories page itself", async () => {
    start(["/activity", "/memory"]);
    const view = open("adult", "/");
    const link = await rail(view).findByRole("link", { name: "Memories" });
    expect(link.getAttribute("href")).toBe("/memory");
    fireEvent.click(link);
    expect(await view.findByText("Likes oat milk")).toBeTruthy();
    expect(view.getByTestId("where").textContent).toBe("/memory");
  });

  test("opened straight at /memory the page sits inside the shell, with the rail around it", async () => {
    const view = open("adult", "/memory");
    expect(await view.findByText("Likes oat milk")).toBeTruthy();
    expect(view.container.querySelector('nav[aria-label="Primary navigation"]')).toBeTruthy();
  });

  test("Memories is listed on the All apps page", async () => {
    const view = open("adult", "/all-apps");
    expect((await view.findAllByText("Memories")).length).toBeGreaterThan(0);
  });

  test("a guest has no Memories entry and the page sends them home", async () => {
    start(["/activity", "/memory"]);
    const view = open("guest", "/all-apps");
    await rail(view).findByRole("link", { name: "All apps" });
    expect(view.queryAllByText("Memories").length).toBe(0);
    expect(rail(view).queryByRole("link", { name: "Memories" })).toBeNull();
    cleanup();
    const direct = open("guest", "/memory");
    await waitFor(() => expect(direct.getByTestId("where").textContent).toBe("/"));
  });

  test("the old Settings route still opens the same memories, and /memories lands on /memory with its ids", async () => {
    const settings = open("adult", "/settings/privacy-memory/memories");
    expect(await settings.findByText("Likes oat milk")).toBeTruthy();
    cleanup();
    const old = open("adult", "/memories?ids=m1");
    expect(await old.findByText("Likes oat milk")).toBeTruthy();
    expect(old.getByTestId("where").textContent).toBe("/memory?ids=m1");
  });
});
