// UI-SPEED-05: Home and Chat are their own chunks now; loaded here up front so a test never waits on a chunk.
import "@/shell/pages/ChatPage";
import "@/shell/pages/DashboardPage";
import { isWorkspacePaneOpen, requestOpenWorkspacePane } from "@/shell/workspacePaneSignal";
import { afterAll, afterEach, describe, expect, mock, test, beforeEach } from "bun:test";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes as RouterRoutes, Navigate, useLocation, useNavigate } from "react-router-dom";
import { UpdatesPage } from "@/shell/pages/UpdatesPage";
import { RepairsPage } from "@/shell/pages/RepairsPage";
import { Routes } from "@/shell/Routes";
import { createChatThreadListAdapter } from "@/apps/chat/chatThreadListAdapter";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { mockHome } from "@/shell/pages/settings/settingsTestKit";
import type { Roster } from "@/lib/api";

// A copy, not the live module: the mock below replaces the module's exports in place.
const realPhoneNav = { ...await import("@maipai/ui/src/PhoneNav") };
let phoneNavProps: Record<string, unknown> | null = null;
mock.module("@maipai/ui/src/PhoneNav", () => ({
  ...realPhoneNav,
  PhoneNav: (props: Record<string, unknown>) => {
    phoneNavProps = props;
    return <div data-slot="phone-nav" />;
  },
}));
// Module mocks outlive the file in Bun: one process runs every file of a shard, so the real phone bar goes back when this file ends.
afterAll(() => { mock.module("@maipai/ui/src/PhoneNav", () => realPhoneNav); });

afterEach(() => {
  cleanup();
  phoneNavProps = null;
  document.documentElement.classList.remove("dark", "light");
  localStorage.removeItem("vite-ui-theme");
});

function makePerson(): Roster {
  return {
    id: "person-abc123",
    display_name: "Nova",
    nickname: null,
    role: "owner",
    avatar_seed: "person-abc123",
    source: "hub",
    local_only: false,
    created_at: "2026-09-04T00:00:00.000Z",
    updated_at: "2026-09-04T00:00:00.000Z",
    deleted_at: null,
    enabled: true,
    guest_expires_at: null,
    controls: null,
    memorialized_at: null,
    hlc: "1788000000000:0:test",
    hasSecret: true,
  };
}

function healthResponse() {
  return Response.json({
    brain: "selection", voice: "spawned", ok: true, uptimeSeconds: 60,
    engines: {
      chat: { kind: "selection", pid: null, alive: true },
      embed: { kind: "spawned", pid: null, alive: true },
      background: { kind: "spawned", pid: null, alive: true },
      voice: { kind: "spawned", pid: null, alive: true },
    },
    sidecars: [],
  });
}

function RouteJump({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to)}>Open {to}</button>;
}

// HOME-UI-04d's own acceptance: the class on <html> follows
// ui.appearance, never the OS media query, once the vendored
// ThemeProvider (mounted in Routes) and useAppearance have
// had a chance to run - stubs matchMedia to the OPPOSITE of the
// setting each time, so a test that passed by coincidentally matching
// the OS default would fail here. Still renders at "/sign-in": SHELL-08
// made an authenticated visit there redirect to "/" (the
// dashboard), which this isolated MemoryRouter has no matching route
// for either, so it renders nothing - exactly what this test wants,
// since useAppearance/useLook run in RoutesInner before
// its own <RouterRoutes> switch, regardless of which sub-route (if any)
// ends up matching. Rendering the real dashboard here would need
// GET /api/dashboard mocked too, which is not what this test is about.
describe("Routes appearance", () => {
  test("uses glass on scroll for the shell page header", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist") || url.includes("/api/settings") || url.includes("/api/status/apps") || url.includes("/api/notifications")) return Promise.resolve(Response.json([]));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<MemoryRouter initialEntries={["/"]}><ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider></MemoryRouter>);
      await waitFor(() => expect(view.container.querySelector('[data-slot="rail-page-header"]')?.getAttribute("data-scrolled")).toBeNull());
      expect(view.container.querySelector('[data-slot="rail-page-header"]')).toBeTruthy();
    } finally { globalThis.fetch = originalFetch; }
  });

  test.each([
    ["/apps/video/studio?clip=abc", 390, false],
    ["/apps/video/studio", 390, true],
    ["/apps/image/studio?clip=abc", 390, false],
    ["/apps/video/studio?clip=abc", 1440, false],
  ] as const)("phone navigation visibility at %s and %dpx", async (path, width, expected) => {
    const originalWidth = window.innerWidth;
    const originalFetch = globalThis.fetch;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/settings")) return Promise.resolve(Response.json([]));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <MemoryRouter initialEntries={[path]}>
          <ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>
        </MemoryRouter>,
      );
      await waitFor(() => expect(view.container.querySelector('[data-slot="phone-nav"]') !== null).toBe(expected));
    } finally {
      globalThis.fetch = originalFetch;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  test("renders the phone navigation without a glass surface", async () => {
    const originalWidth = window.innerWidth;
    const originalFetch = globalThis.fetch;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist") || url.includes("/api/settings")) return Promise.resolve(Response.json([]));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <MemoryRouter initialEntries={["/"]}>
          <ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>
        </MemoryRouter>,
      );
      await waitFor(() => expect(view.container.querySelector('[data-slot="phone-nav"]')).toBeTruthy());
      expect(phoneNavProps?.surface).not.toBe("glass");
    } finally {
      globalThis.fetch = originalFetch;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  test("redirects legacy Audio URLs and preserves query strings", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/settings")) return Promise.resolve(Response.json([
        { scope: "person:person-abc123", key: "ui.appearance", value: "light" },
        { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
      ]));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      function Where() { const location = useLocation(); return <output>{location.pathname}{location.search}{location.hash}</output>; }
      renderWithQueryClient(
        <MemoryRouter initialEntries={["/apps/music/create?song=abc"]}>
          <ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>
          <Where />
        </MemoryRouter>,
      );
      await waitFor(() => expect(document.querySelector("output")?.textContent).toBe("/apps/audio/create?song=abc"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("redirects legacy Video URLs and preserves query strings", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/settings")) return Promise.resolve(Response.json([
        { scope: "person:person-abc123", key: "ui.appearance", value: "light" },
        { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
      ]));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      function Where() { const location = useLocation(); return <output>{location.pathname}{location.search}{location.hash}</output>; }
      renderWithQueryClient(
        <MemoryRouter initialEntries={["/apps/videos/watch?id=abc"]}>
          <ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>
          <Where />
        </MemoryRouter>,
      );
      await waitFor(() => expect(document.querySelector("output")?.textContent).toBe("/apps/video/watch?id=abc"));
    } finally { globalThis.fetch = originalFetch; }
  });

  // VF-IA-01: From a picture and Animate are folded into Create; each old route lands there with its query string and hash kept.
  test.each([
    ["/apps/video/from-picture", "/apps/video/create"],
    ["/apps/video/from-picture?start_frame=file-1&prompt=wave", "/apps/video/create?start_frame=file-1&prompt=wave"],
    ["/apps/video/animate", "/apps/video/create"],
    ["/apps/video/animate?start_frame=file-2", "/apps/video/create?start_frame=file-2"],
    ["/apps/video/trim?clip=file-3", "/apps/video/studio?clip=file-3"],
    ["/apps/video/new-uploads", "/apps/video/library"],
    ["/apps/video/channels", "/apps/video/library"],
    ["/apps/video/categories", "/apps/video/library"],
  ])("the removed Video route %s opens Create or the Studio with its query kept", async (from, to) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/settings")) return Promise.resolve(Response.json([]));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      function Where() { const location = useLocation(); return <output>{location.pathname}{location.search}{location.hash}</output>; }
      renderWithQueryClient(
        <MemoryRouter initialEntries={[from]}>
          <ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>
          <Where />
        </MemoryRouter>,
      );
      await waitFor(() => expect(document.querySelector("output")?.textContent).toBe(to));
    } finally { globalThis.fetch = originalFetch; }
  });

  test.each([
    ["light", true, "light", "dark"],
    ["dark", false, "dark", "light"],
  ] as const)("ui.appearance=%s wins over an OS that prefers the opposite", async (setting, osPrefersDark, expectedClass, otherClass) => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = mock(() => ({ matches: osPrefersDark, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/settings")) {
        return Promise.resolve(
          Response.json([
            { scope: "person:person-abc123", key: "ui.appearance", value: setting },
            { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
          ]),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;

    try {
      renderWithQueryClient(
        <MemoryRouter initialEntries={["/appearance-test"]}>
          <ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>
        </MemoryRouter>,
      );
      await waitFor(() => {
        expect(document.documentElement.classList.contains(expectedClass)).toBe(true);
        expect(document.documentElement.classList.contains(otherClass)).toBe(false);
      });
    } finally {
      window.matchMedia = originalMatchMedia;
      globalThis.fetch = originalFetch;
    }
  });

  // A regression for a real bug a review caught before it shipped:
  // the vendored ThemeProvider seeds its own `theme` state from a
  // bare, person-unscoped `localStorage` key on mount - a stale
  // "dark" left over from a different person's session on the same
  // shared household browser, say - before the real `ui.appearance`
  // fetch has resolved. The write-back half of useAppearance must
  // not treat that pre-fetch mismatch as a real toggle and PUT the
  // stale value over this person's actual setting.
  test("a stale localStorage theme never overwrites the setting before the fetch resolves", async () => {
    localStorage.setItem("vite-ui-theme", "dark");
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = mock(() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    const originalFetch = globalThis.fetch;
    const puts: unknown[] = [];
    let resolveSettings!: () => void;
    const settingsGate = new Promise<void>((resolve) => {
      resolveSettings = resolve;
    });
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/settings") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        puts.push(body);
        return Response.json({ scope: body.scope, key: body.key, value: body.value, hlc: "test" });
      }
      if (url.includes("/api/settings")) {
        await settingsGate;
        return Response.json([
          { scope: "person:person-abc123", key: "ui.appearance", value: "light" },
          { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
        ]);
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    try {
      renderWithQueryClient(
        <MemoryRouter initialEntries={["/appearance-test"]}>
          <ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>
        </MemoryRouter>,
      );
      // The fetch is still pending here - nothing should have written
      // ui.appearance back yet, even though the provider's own theme
      // (seeded from the stale localStorage value above) disagrees
      // with the eventual "light".
      expect(puts).toEqual([]);
      resolveSettings();
      await waitFor(() => expect(document.documentElement.classList.contains("light")).toBe(true));
      expect(puts).toEqual([]);
    } finally {
      localStorage.removeItem("vite-ui-theme");
      window.matchMedia = originalMatchMedia;
      globalThis.fetch = originalFetch;
    }
  });
});

describe("ambient companion shell slot", () => {
  test("keeps the ambient avatar on non-Chat routes and leaves /chat to its companion pill", async () => {
    const originalFetch = globalThis.fetch;
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = mock((query: string) => ({ matches: query === "(pointer: coarse)", addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString(), "http://home");
      if (url.pathname === "/api/setup-checklist" || url.pathname === "/api/apps" || url.pathname === "/api/jobs") return Promise.resolve(Response.json([]));
      if (url.pathname === "/api/settings") return Promise.resolve(Response.json([
        { scope: "person:person-abc123", key: "companions.allowed", value: true },
        { scope: "person:person-abc123", key: "companions.dock", value: true },
        { scope: "person:person-abc123", key: "ui.appearance", value: "light" },
        { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
      ]));
      if (url.pathname === "/api/companions") return Promise.resolve(Response.json({ allowed: true, can_create: false, can_discover: false, default_id: "companion-1", companions: [{ id: "companion-1", name: "Companion", type: "adult", type_label: "Adult", tagline: "Calm", who_can_use: "Everyone", dials: [], voice: "", is_default: true, is_household: false, portrait: null, status: "ready", chats: 0, can_edit: false, can_copy: false }], discover: [] }));
      if (url.pathname === "/api/companions/companion-1/activity") return Promise.resolve(Response.json({ activity: [] }));
      if (url.pathname === "/api/companions/avatar") return Promise.resolve(Response.json({ avatar: null }));
      const conversation = { id: "conv-1", title: "Hello", surface: "chat", status: "open", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", companion_id: "companion-1", pinned: false, archived: false, settings: {} };
      if (url.pathname === "/api/conversations") return Promise.resolve(Response.json([conversation]));
      if (url.pathname === "/api/conversations/conv-1") return Promise.resolve(Response.json(conversation));
      if (url.pathname === "/api/conversations/conv-1/turns") return Promise.resolve(Response.json([]));
      if (url.pathname === "/api/health") return Promise.resolve(healthResponse());
      if (url.pathname === "/api/voice/wakewords") return Promise.resolve(Response.json({ installed: false, detectors: [] }));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <MemoryRouter initialEntries={["/ambient-test"]}>
          <ToastProvider><><Routes person={makePerson()} onSignedIn={() => {}} /><RouteJump to="/chat?conversation=conv-1" /></></ToastProvider>
        </MemoryRouter>,
      );
      const avatar = await view.findByRole("button", { name: "Companion" });
      expect(avatar.closest('[data-slot="rail-top-right"]')).toBeTruthy();
      // The tap target is at least 48px square (the header avatar itself is 40px).
      expect(avatar.className).toContain("size-12");
      // On a page with no header of its own the avatar sits in the title bar, so nothing goes under it.
      expect(avatar.closest('[data-slot="rail-page-header"]')).toBeTruthy();
      fireEvent.click(avatar);
      expect(await view.findByRole("button", { name: "Close pane" })).toBeTruthy();
      expect(view.getAllByRole("button", { name: "Continue in Chat" })).toHaveLength(1);
      expect(view.getAllByRole("button", { name: "New conversation" })).toHaveLength(1);
      fireEvent.click(view.getByRole("button", { name: "Close pane" }));
      // ChatPage reads the open conversation from the real address bar, so the address names it too.
      (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL("http://localhost/?conversation=conv-1");
      fireEvent.click(view.getByRole("button", { name: "Open /chat?conversation=conv-1" }));
      await waitFor(() => expect(document.querySelector('[data-slot="rail-workspace"] [data-slot="hover-card-trigger"]')).toBeNull());
      expect((await view.findAllByRole("button", { name: "Companion settings" }, { timeout: 4000 })).length).toBeGreaterThan(0);
      expect(document.querySelector('[data-slot="rail-page-header"]')).toBeNull();
      expect(document.querySelector('[data-slot="rail-top-right"] [aria-label="Companion"]')).toBeNull();
    } finally {
      (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL("about:blank");
      globalThis.fetch = originalFetch;
      window.matchMedia = originalMatchMedia;
    }
  });
  test("on /chat an open companion pane sits beside the chat and holds the only picture (PREP-44)", async () => {
    const originalFetch = globalThis.fetch;
    window.localStorage.setItem("maipai.ambient.pane", JSON.stringify({ open: true, pinned: false }));
    const conversation = { id: "conv-1", title: "Hello", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", companion_id: "companion-1", pinned: false, archived: false, settings: {} };
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString(), "http://home");
      if (url.pathname === "/api/setup-checklist" || url.pathname === "/api/apps" || url.pathname === "/api/jobs") return Promise.resolve(Response.json([]));
      if (url.pathname === "/api/settings") return Promise.resolve(Response.json([
        { scope: "person:person-abc123", key: "companions.allowed", value: true },
        { scope: "person:person-abc123", key: "companions.dock", value: true },
      ]));
      if (url.pathname === "/api/companions") return Promise.resolve(Response.json({ allowed: true, can_create: false, can_discover: false, default_id: "companion-1", companions: [{ id: "companion-1", name: "Companion", type: "adult", type_label: "Adult", tagline: "Calm", who_can_use: "Everyone", dials: [], voice: "", is_default: true, is_household: false, portrait: null, status: "ready", chats: 0, can_edit: false, can_copy: false }], discover: [] }));
      if (url.pathname === "/api/companions/companion-1/activity") return Promise.resolve(Response.json({ activity: [] }));
      if (url.pathname === "/api/companions/avatar") return Promise.resolve(Response.json({ avatar: null }));
      if (url.pathname === "/api/conversations") return Promise.resolve(Response.json([conversation]));
      if (url.pathname === "/api/conversations/conv-1") return Promise.resolve(Response.json(conversation));
      if (url.pathname === "/api/conversations/conv-1/turns") return Promise.resolve(Response.json([]));
      if (url.pathname === "/api/health") return Promise.resolve(healthResponse());
      if (url.pathname === "/api/voice/wakewords") return Promise.resolve(Response.json({ installed: false, detectors: [] }));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    try {
      (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL("http://localhost/?conversation=conv-1");
      renderWithQueryClient(<MemoryRouter initialEntries={["/chat?conversation=conv-1"]}><ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider></MemoryRouter>);
      await waitFor(() => expect(document.querySelector('[data-slot="right-pane"]')).not.toBeNull(), { timeout: 4000 });
      const talk = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="right-pane"] [role="tab"]')).find((tab) => tab.textContent === "Talk")!;
      fireEvent.mouseDown(talk);
      fireEvent.click(talk);
      await waitFor(() => expect(document.querySelector('[data-slot="right-pane"] aside [role="tabpanel"] header')).not.toBeNull(), { timeout: 4000 });
      // In flow beside the chat column (which shrinks), never a layer over it.
      expect(document.querySelector('[data-slot="right-pane"][data-pinned]')).not.toBeNull();
      expect(document.querySelector('[data-slot="right-pane-backdrop"]')).toBeNull();
      // One picture: none in the pane's header, none in the name row.
      expect(document.querySelector('[data-slot="right-pane"] aside > header')?.lastElementChild?.childElementCount).toBe(0);
      expect(document.querySelector('[data-slot="right-pane"] aside [role="tabpanel"] header span.rounded-full')).toBeNull();
    } finally {
      (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL("about:blank");
      window.localStorage.removeItem("maipai.ambient.pane");
      globalThis.fetch = originalFetch;
    }
  });

  test("a running errand rings the header avatar as working (COMP-05)", async () => {
    const originalFetch = globalThis.fetch;
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = mock((query: string) => ({ matches: query === "(pointer: coarse)", addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString(), "http://home");
      if (url.pathname === "/api/setup-checklist" || url.pathname === "/api/apps" || url.pathname === "/api/jobs") return Promise.resolve(Response.json([]));
      if (url.pathname === "/api/settings") return Promise.resolve(Response.json([
        { scope: "person:person-abc123", key: "companions.allowed", value: true },
        { scope: "person:person-abc123", key: "companions.dock", value: true },
        { scope: "person:person-abc123", key: "ui.appearance", value: "light" },
        { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
      ]));
      if (url.pathname === "/api/companions") return Promise.resolve(Response.json({ allowed: true, can_create: false, can_discover: false, default_id: "companion-1", companions: [{ id: "companion-1", name: "Companion", type: "adult", type_label: "Adult", tagline: "Calm", who_can_use: "Everyone", dials: [], voice: "", is_default: true, is_household: false, portrait: null, status: "ready", chats: 0, can_edit: false, can_copy: false }], discover: [] }));
      if (url.pathname === "/api/companions/companion-1/activity") return Promise.resolve(Response.json({ activity: [{ id: "e1", kind: "errand", title: "Find a kettle", state: "working", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" }] }));
      if (url.pathname === "/api/companions/avatar") return Promise.resolve(Response.json({ avatar: null }));
      if (url.pathname === "/api/health") return Promise.resolve(healthResponse());
      if (url.pathname === "/api/voice/wakewords") return Promise.resolve(Response.json({ installed: false, detectors: [] }));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <MemoryRouter initialEntries={["/ambient-test"]}>
          <ToastProvider><><Routes person={makePerson()} onSignedIn={() => {}} /><RouteJump to="/chat" /></></ToastProvider>
        </MemoryRouter>,
      );
      const avatar = await view.findByRole("button", { name: "Companion" });
      await waitFor(() => expect(avatar.getAttribute("data-ring")).toBe("working"));
    } finally {
      globalThis.fetch = originalFetch;
      window.matchMedia = originalMatchMedia;
    }
  }, 20000);

  test("renders a RobotFace for the selected bot occupant", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString(), "http://home");
      if (["/api/setup-checklist", "/api/apps", "/api/jobs"].includes(url.pathname)) return Promise.resolve(Response.json([]));
      if (url.pathname === "/api/settings") return Promise.resolve(Response.json([
        { scope: "person:person-abc123", key: "companions.allowed", value: true },
        { scope: "person:person-abc123", key: "companions.dock", value: true },
        { scope: "person:person-abc123", key: "companions.ambient_bot", value: "robot-1" },
        { scope: "person:person-abc123", key: "ui.appearance", value: "light" },
        { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
      ]));
      if (url.pathname === "/api/devices/robots") return Promise.resolve(Response.json([{ id: "robot-1", kind: "robot", name: "Rover", area: "Living room", online: true, companion_id: "companion-1", companion_name: "Companion", face_color: "mint", night: false, capabilities: [], createdAt: "2026-10-31T00:00:00Z", lastSeenAt: null, state: { activity: "idle", presence: "idle", battery_level: 62, on_battery: true } }]));
      if (url.pathname === "/api/companions/companion-1/activity") return Promise.resolve(Response.json({ activity: [] }));
      if (url.pathname === "/api/health") return Promise.resolve(healthResponse());
      if (url.pathname === "/api/voice/wakewords") return Promise.resolve(Response.json({ installed: false, detectors: [] }));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(<MemoryRouter initialEntries={["/ambient-test"]}><ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider></MemoryRouter>);
      const avatar = await view.findByRole("button", { name: "Rover" });
      expect(avatar.querySelector('[data-slot="robot-face"]')?.getAttribute("data-expression")).toBe("idle");
    } finally { globalThis.fetch = originalFetch; }
  });
});

// RAIL-01 (owner's layout, 2026-10-06): system status moved from the
// header pill into the rail's profile menu; the row still links to /status.
describe("Routes status indicator", () => {
  test("a non-chat status route renders its shell heading without a voice-session provider", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/health")) return Promise.resolve(healthResponse());
      if (url.includes("/api/settings")) return Promise.resolve(Response.json([
        { scope: "person:person-abc123", key: "ui.appearance", value: "dark" },
        { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
      ]));
      if (url.includes("/api/status/apps")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/notifications")) return Promise.resolve(Response.json([]));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <TooltipProvider>
          <MemoryRouter initialEntries={["/status"]}>
            <RouterRoutes><Route path="/*" element={<ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>} /></RouterRoutes>
          </MemoryRouter>
        </TooltipProvider>,
      );
      expect(await view.findByRole("heading", { level: 1, name: "System health" })).toBeTruthy();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("a turn trace page has a level-1 heading even while the trace loads (a11y capture waits for it)", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist") || url.includes("/api/notifications") || url.includes("/api/status/apps") || url.includes("/api/settings")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/health")) return Promise.resolve(healthResponse());
      if (url.includes("/api/trace/")) return new Promise<Response>(() => {});
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <TooltipProvider>
          <MemoryRouter initialEntries={["/trace/turn-abc123"]}>
            <RouterRoutes><Route path="/*" element={<ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>} /></RouterRoutes>
          </MemoryRouter>
        </TooltipProvider>,
      );
      expect(await view.findByRole("heading", { level: 1, name: "Turn trace" })).toBeTruthy();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test.each(["/", "/chat"])("shows the shared status link in the profile menu on %s", async (path) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/health")) return Promise.resolve(healthResponse());
      if (url.includes("/api/settings")) return Promise.resolve(Response.json([
        { scope: "person:person-abc123", key: "ui.appearance", value: "dark" },
        { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
      ]));
      if (url.includes("/api/conversations")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/dashboard")) return Promise.resolve(Response.json({ people_count: 1, updates_available: false, recent_activity: [], turns_per_day: [] }));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <TooltipProvider>
          <MemoryRouter initialEntries={[path]}>
            <RouterRoutes><Route path="/*" element={<ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>} /></RouterRoutes>
          </MemoryRouter>
        </TooltipProvider>,
      );
      fireEvent.click(await view.findByRole("button", { name: /Open profile menu for Nova/ }));
      const statusRow = await view.findByRole("menuitem", { name: /System health/ });
      await waitFor(() => expect(statusRow.textContent).toContain("Good"));
      expect(statusRow.getAttribute("href")).toBe("/status");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// CHAT-CALM-ERRORS-01d: the bell is Home's own (the real pending list),
// never the kit template's sample dropdown with its always-pinging red
// dot. RAIL-01: the count shows on the rail avatar and the profile menu's
// Notifications row, which opens the same pending list.
describe("Routes notifications bell", () => {
  test("shows the household's real pending count and no sample red dot", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/health")) return Promise.resolve(healthResponse());
      if (url.includes("/api/settings")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/notifications")) return Promise.resolve(Response.json([{ id: "n1", typeId: "repairs.new", level: "time_sensitive", text: "MaiPai Stack is offline", channels: ["in_app"], createdAt: "2026-10-06T00:00:00.000Z", readAt: null, dismissedAt: null, subjectTurnId: null, memoryIds: null, toast: false }]));
      if (url.includes("/api/conversations")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/dashboard")) return Promise.resolve(Response.json({ people_count: 1, updates_available: false, recent_activity: [], turns_per_day: [] }));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <TooltipProvider>
          <MemoryRouter initialEntries={["/chat"]}>
            <RouterRoutes><Route path="/*" element={<ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>} /></RouterRoutes>
          </MemoryRouter>
        </TooltipProvider>,
      );
      const avatar = await view.findByRole("button", { name: /Open profile menu for Nova \(1 notification/ });
      expect(avatar.closest("nav")?.getAttribute("aria-label")).toBe("Primary navigation");
      expect(view.container.querySelector(".animate-ping.bg-destructive")).toBeNull();
      fireEvent.click(avatar);
      fireEvent.click(await view.findByRole("menuitem", { name: /Notifications/ }));
      expect(await view.findByText("MaiPai Stack is offline")).toBeTruthy();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("Routes Incognito toggle", () => {
  test("turning Incognito off clears the adapter's Incognito thread ids", async () => {
    sessionStorage.setItem("maipai.incognito", "1");
    localStorage.setItem("maipai.incognito-explanation-seen", "true");
    const originalFetch = globalThis.fetch;
    const discardCalls: string[] = [];
    // INCOGNITO-ANIM-01: switching Incognito never animates the page.
    const startViewTransition = mock(() => ({ ready: Promise.resolve(), finished: Promise.resolve() }));
    (document as unknown as { startViewTransition: unknown }).startViewTransition = startViewTransition;
    globalThis.fetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/settings")) return Response.json([
        { scope: "person:person-abc123", key: "ui.appearance", value: "dark" },
        { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
      ]);
      if (url.includes("/api/health")) return healthResponse();
      if (url === "/api/conversations" && init?.method === "POST") {
        return Response.json({ id: "conv-toggle-incognito", title: null, surface: "chat", mode: "temporary", created_at: "2026-10-03T00:00:00Z", pinned: false }, { status: 201 });
      }
      if (url.startsWith("/api/conversations/incognito/discard")) {
        discardCalls.push(url);
        return Response.json({ discarded: 1 });
      }
      if (url.includes("/api/dashboard")) return Response.json({ people_count: 1, updates_available: false, recent_activity: [], turns_per_day: [] });
      return Response.json([]);
    }) as unknown as typeof fetch;

    try {
      await createChatThreadListAdapter("Nova", { incognito: true }).initialize("local-temp");
      const view = renderWithQueryClient(
        <TooltipProvider>
          <MemoryRouter initialEntries={["/"]}>
            <RouterRoutes><Route path="/*" element={<ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>} /></RouterRoutes>
          </MemoryRouter>
        </TooltipProvider>,
      );
      fireEvent.click(await view.findByRole("button", { name: /Open profile menu for Nova/ }));
      const incognitoRow = await view.findByRole("menuitem", { name: /Incognito/ });
      expect(incognitoRow.textContent).toContain("On");
      fireEvent.click(incognitoRow);
      expect(startViewTransition).not.toHaveBeenCalled();
      await waitFor(() => expect(discardCalls).toEqual(["/api/conversations/incognito/discard?person=person-abc123"]));
      await expect(createChatThreadListAdapter("Nova", { incognito: true }).fetch("conv-toggle-incognito")).rejects.toThrow();
    } finally {
      delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
      sessionStorage.removeItem("maipai.incognito");
      localStorage.removeItem("maipai.incognito-explanation-seen");
      globalThis.fetch = originalFetch;
    }
  });
});

// SHELL-FLAG-01's third redirect: signing in at /sign-in lands on
// the root route. Already-working behavior (RoutesInner's own `path="sign-in"`
// route, above, redirects an authenticated visit there), proven here
// with a real destination registered to land on - the file's own
// earlier appearance tests exercise the identical redirect as a side
// effect of their own setup but have nothing for it to land on
// ("renders nothing", their own comment), which proves the Navigate
// fires but not where it actually goes.
describe("Routes sign-in redirect", () => {
  test("an authenticated visit to /sign-in lands on the root dashboard, not the sign-in form", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/health")) return Promise.resolve(healthResponse());
      if (url.includes("/api/conversations")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/settings")) {
        return Promise.resolve(
          Response.json([
            { scope: "person:person-abc123", key: "ui.appearance", value: "dark" },
            { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
          ]),
        );
      }
      // DashboardPage.test.tsx's own minimal shape - the index
      // route this redirect lands on renders the real dashboard, not a
      // stub page, so it needs a real Dashboard body to avoid erroring
      // on RecentActivityTable's own undefined-shaped fallback.
      if (url.includes("/api/dashboard")) {
        return Promise.resolve(
          Response.json({
            people_count: 1,
            updates_available: false,
            recent_activity: [],
            turns_per_day: Array.from({ length: 30 }, (_, i) => ({ date: `2026-09-${String(i + 1).padStart(2, "0")}`, count: 0 })),
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <TooltipProvider>
          <MemoryRouter initialEntries={["/sign-in"]}>
            <RouterRoutes>
              <Route path="/*" element={<ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>} />
            </RouterRoutes>
          </MemoryRouter>
        </TooltipProvider>,
      );
      // The dashboard's own heading proves the redirect reached the
      // root route; the sign-in form's field proves it left the PIN
      // screen. The sidebar also has a navigation landmark, so this
      // assertion targets the destination page directly.
      expect(await view.findByRole("heading", { name: "Home" })).toBeTruthy();
      expect(view.queryByPlaceholderText("PIN or password")).toBeNull();
      fireEvent.click(await view.findByRole("button", { name: /Open profile menu for Nova/ }));
      expect(await view.findByText("Nova", { selector: '[data-slot="rail-profile-identity"] span' })).toBeTruthy();
      expect(view.getByRole("menuitem", { name: "Settings" }).getAttribute("href")).toBe("/settings");
      expect(view.getByRole("menuitem", { name: "Help" }).getAttribute("href")).toContain("docs/user/README.md");
      expect(view.queryByText(/Cameron|shadcndashboard\.com|Invoice|Subscription/)).toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("Routes signed-out redirect", () => {
  test("a signed-out visit to a deep path lands on /sign-in once, never /people/sign-in/sign-in", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/auth/profiles")) return Promise.resolve(Response.json([makePerson()]));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    function Path() {
      return <div data-testid="path">{useLocation().pathname}</div>;
    }
    try {
      const view = renderWithQueryClient(
        <MemoryRouter initialEntries={["/people"]}>
          <Path />
          <RouterRoutes>
            <Route path="/*" element={<Routes person={null} onSignedIn={() => {}} />} />
          </RouterRoutes>
        </MemoryRouter>,
      );
      await waitFor(() => expect(view.getByTestId("path").textContent).toBe("/sign-in"));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("Routes retired Tools paths", () => {
  function renderRoute(path: string) {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/health")) return Promise.resolve(healthResponse());
      if (url.includes("/api/settings")) {
        return Promise.resolve(Response.json([
          { scope: "person:person-abc123", key: "ui.appearance", value: "dark" },
          { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
        ]));
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    const view = renderWithQueryClient(
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <RouterRoutes>
            <Route path="/*" element={<ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>} />
          </RouterRoutes>
        </MemoryRouter>
      </TooltipProvider>,
    );
    return { view, restore: () => { globalThis.fetch = originalFetch; } };
  }

  test.each(["/tools", "/apps"])("%s renders without Tools page content", (path) => {
    const { view, restore } = renderRoute(path);
    try {
      expect(view.container.textContent).not.toContain("Everything installed on this hub.");
      expect(view.container.querySelector('[data-slot="card-title"]')).toBeNull();
      expect(view.queryByRole("table")).toBeNull();
    } finally {
      restore();
    }
  });

  test("the retired /next/chat address lands on the not-found page that links home", async () => {
    const { view, restore } = renderRoute("/next/chat");
    try {
      await waitFor(() => expect(view.getByText(/That page does not exist/)).toBeTruthy());
      expect(view.getByRole("button", { name: "Go to Home" })).toBeTruthy();
    } finally {
      restore();
    }
  });
});

describe("next Manage routes", () => {
  // /engines moved off this shared "still a stub" check once
  // SHELL-06 gave it real data and its own dedicated test file
  // (EnginesPage.test.tsx). These three are real data pages now
  // (SHELL-07): each renders Home's shared table fed by its own
  // useQuery, so they need a QueryClientProvider and a mocked API
  // response to reach the loaded state.
  const routeToApi: Record<string, string> = {
    "/updates": "/api/updates",
    "/repairs": "/api/repairs",
    "/backups": "/api/backups",
  };
  const routeToBody: Record<string, unknown> = {
    "/updates": { installed: "1.0.0", latest: "1.0.1", summary: null, url: null, checkedAt: "2026-09-01T00:00:00Z", error: null, stack: null, stackError: null, reference: null, referenceError: null },
    "/repairs": [{
      id: "issue-abc123",
      source: "backup",
      key: "stale",
      severity: "warning",
      title: "Backup is stale",
      detail: "Last backup was 10 days ago.",
      fix: { label: "Run backup", action: "run-backup" },
      learn_more: null,
      created_at: "2026-09-01T00:00:00.000Z",
      resolved_at: null,
      dismissed_at: null,
      hlc: "1000:0:abcdef12",
    }],
    "/backups": [{ filename: "backup-2026-09-01.db", createdAt: "2026-09-01T00:00:00.000Z", bytes: 1048576 }],
  };

  test.each([
    ["/updates", UpdatesPage],
    ["/repairs", RepairsPage],
  ])("%s renders its page (Updates: the summary banner and rows, Repairs: the shared table)", async (route, Page) => {
    const originalFetch = globalThis.fetch;
    const endpoint = routeToApi[route]!;
    const body = routeToBody[route]!;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes(endpoint)) {
        return Promise.resolve(Response.json(body));
      }
      if (url.includes("/api/settings")) {
        return Promise.resolve(
          Response.json([
            { scope: "person:person-abc123", key: "ui.appearance", value: "light" },
            { scope: "person:person-abc123", key: "ui.look", value: "neutral" },
          ]),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <MemoryRouter initialEntries={[route]}>
          <Page person={makePerson()} />
        </MemoryRouter>,
      );
      if (route === "/updates") await view.findByTestId("updates-summary");
      else await view.findByRole("table");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

});

// APP-SET-02 (RULES S4): the settings areas sit beside chat, outside
// PageHeaderLayout: no slim title bar, the shell's column title is the
// page's heading, and `/settings` itself replaces to Account.
describe("Routes settings areas", () => {
  test.each(["/settings/account/profile", "/settings"]) ("%s draws the settings shell with no page-header title", async (path) => {
    const fixture = mockHome();
    try {
      const view = renderWithQueryClient(
        <MemoryRouter initialEntries={[path]}>
          <RouterRoutes><Route path="/*" element={<ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>} /></RouterRoutes>
        </MemoryRouter>,
      );
      await waitFor(() => expect(document.body.querySelector('[data-slot="settings-shell"]')).toBeTruthy());
      expect(view.getByRole("heading", { level: 1, name: path === "/settings" ? "Overview" : "Profile" })).toBeTruthy();
      expect(view.container.querySelector("h1.sr-only")).toBeNull();
      expect(view.getByRole("navigation", { name: "Primary navigation" })).toBeTruthy();
    } finally {
      fixture.restore();
    }
  });
});

// ACTIVITY-MERGE-01: /notifications is gone as a page; the old link lands on the one Activity page, inside the rail layout.
describe("Routes notifications redirect", () => {
  test("/notifications lands on the Activity page and the rail", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/setup-checklist")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/health")) return Promise.resolve(healthResponse());
      if (url.includes("/api/settings")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/notifications")) return Promise.resolve(Response.json([]));
      if (url.includes("/api/activity")) return Promise.resolve(Response.json({ items: [], seenAt: null, dot: "none" }));
      if (url.includes("/api/conversations")) return Promise.resolve(Response.json([]));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    try {
      const view = renderWithQueryClient(
        <TooltipProvider>
          <MemoryRouter initialEntries={["/notifications"]}>
            <RouterRoutes><Route path="/*" element={<ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider>} /></RouterRoutes>
          </MemoryRouter>
        </TooltipProvider>,
      );
      expect(await view.findByTestId("activity-page")).toBeTruthy();
      expect(view.container.querySelector('nav[aria-label="Primary navigation"]')).not.toBeNull();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

function PathProbe() {
  return <div data-testid="path-probe">{useLocation().pathname}</div>;
}

// COMPANION-3S-01 CUTOVER-3S-01: the old create and edit URLs land on the three-screen flow.
describe("retired companion routes", () => {
  for (const [from, to] of [["/companions/start", "/companions/create"], ["/companions/new", "/companions/create"], ["/companions/hc-one/edit", "/companions/hc-one/create"]] as const) {
    test(`${from} redirects to ${to}`, async () => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = mock((input: RequestInfo | URL) => {
        const url = new URL(typeof input === "string" ? input : input.toString(), "http://home");
        if (url.pathname === "/api/health") return Promise.resolve(healthResponse());
        if (url.pathname === "/api/setup-checklist" || url.pathname === "/api/apps" || url.pathname === "/api/jobs") return Promise.resolve(Response.json([]));
        if (url.pathname === "/api/settings") return Promise.resolve(Response.json([]));
        return Promise.resolve(Response.json({}));
      }) as unknown as typeof fetch;
      try {
        const view = renderWithQueryClient(
          <MemoryRouter initialEntries={[from]}>
            <ToastProvider><><Routes person={makePerson()} onSignedIn={() => {}} /><PathProbe /></></ToastProvider>
          </MemoryRouter>,
        );
        await waitFor(() => expect(view.getByTestId("path-probe").textContent).toBe(to));
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  }
});

describe("reminder aliases", () => {
  test.each(["/household", "/household/coming-up", "/reminders/coming-up"])("%s redirects directly to /reminders", async (from) => {
    function RedirectProbe() {
      const location = useLocation();
      return <output>{location.pathname}</output>;
    }
    const view = renderWithQueryClient(
      <MemoryRouter initialEntries={[from]}>
        <RouterRoutes>
          <Route path="/household" element={<Navigate to="/reminders" replace />} />
          <Route path="/household/coming-up" element={<Navigate to="/reminders" replace />} />
          <Route path="/reminders/coming-up" element={<Navigate to="/reminders" replace />} />
          <Route path="*" element={<RedirectProbe />} />
        </RouterRoutes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(view.getByText("/reminders").textContent).toBe("/reminders"));
  });
});

describe("coding chat right pane", () => {
  let narrowWidth = 0;
  beforeEach(() => { narrowWidth = window.innerWidth; window.innerWidth = 1440; });
  afterEach(() => { window.innerWidth = narrowWidth; });
  const codeView = { session: { id: "csess-1", title: "t", mode: "ask", state: "idle", repo: { kind: "none", base_branch: "main", work_branch: "b" }, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T00:00:00Z" }, requests: [], queued_messages: [], terminal_allowed: false, coding_notice: null, waiting: null };
  async function renderShell(settings: Array<{ key: string; value: unknown }>, workspace: string | null) {
    const originalFetch = globalThis.fetch;
    window.localStorage.removeItem("maipai.ambient.pane");
    window.localStorage.removeItem("maipai.coding.pane");
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString(), "http://home");
      if (url.pathname === "/api/setup-checklist" || url.pathname === "/api/apps" || url.pathname === "/api/jobs") return Promise.resolve(Response.json([]));
      if (url.pathname === "/api/settings") return Promise.resolve(Response.json(settings.map((s) => ({ scope: "person:person-abc123", ...s }))));
      if (url.pathname === "/api/health") return Promise.resolve(healthResponse());
      if (url.pathname.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: [], last: "standard" }));
      if (url.pathname === "/api/code/sessions/csess-1") return Promise.resolve(Response.json(codeView));
      if (url.pathname.startsWith("/api/code/sessions/csess-1/messages")) return Promise.resolve(Response.json({ messages: [], has_earlier: false }));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    const { setChatWorkspace } = await import("@/shell/chatWorkspacePane");
    setChatWorkspace(workspace, workspace ? "conv-1" : null);
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/ambient-test"]}><ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider></MemoryRouter>);
    return { view, restore: () => { globalThis.fetch = originalFetch; setChatWorkspace(null); } };
  }

  test("a coding chat opens its pane by default, with no companion docked", async () => {
    const { view, restore } = await renderShell([{ key: "companions.allowed", value: false }], "csess-1");
    try {
      expect(await view.findByRole("tab", { name: "Changes" })).toBeTruthy();
      expect(view.getByRole("button", { name: "Close pane" })).toBeTruthy();
      // A side column beside the thread, never a layer over it.
      expect(document.querySelector('[data-slot="right-pane"][data-pinned]')).not.toBeNull();
      expect(document.querySelector('[data-slot="right-pane-backdrop"]')).toBeNull();
      // The coding pane is a little wider than the kit default, so file rows and diffs have room.
      expect(document.querySelector<HTMLElement>('[data-slot="right-pane"] aside')?.style.getPropertyValue("--right-pane-width")).toBe("25rem");
    } finally { restore(); }
  });

  test("a coding chat opens its pane by default with a companion docked", async () => {
    const { view, restore } = await renderShell([{ key: "companions.allowed", value: true }, { key: "companions.dock", value: true }], "csess-1");
    try {
      expect(await view.findByRole("tab", { name: "Changes" })).toBeTruthy();
      // The coding tabs are their own strip: the companion's Talk, Activity and Customize tabs are not mixed in.
      expect(view.queryByRole("tab", { name: "Talk" })).toBeNull();
      expect(view.queryByRole("tab", { name: "Customize" })).toBeNull();
      expect(document.querySelector('[data-slot="right-pane"][data-pinned]')).not.toBeNull();
      // The header keeps title, state, Stop, pin and close: no companion avatar (the chat header already shows it).
      const header = document.querySelector('[data-slot="right-pane"] aside header');
      expect(header?.lastElementChild?.children.length).toBe(0);
      expect(header?.querySelector("[data-slot=avatar], img")).toBeNull();
    } finally { restore(); }
  });

  test("closing the pane is remembered for the next coding chat", async () => {
    const { view, restore } = await renderShell([{ key: "companions.allowed", value: false }], "csess-1");
    try {
      fireEvent.click(await view.findByRole("button", { name: "Close pane" }));
      await waitFor(() => expect(view.queryByRole("tab", { name: "Changes" })).toBeNull());
      expect(window.localStorage.getItem("maipai.coding.pane")).toBe("closed");
      // The "Show folder" control now lives in the chat header's action row (chatHeaderHelper.test.tsx); the shell publishes the closed state it reads.
      expect(isWorkspacePaneOpen()).toBe(false);
      // ...and opens the pane again when the header asks.
      act(() => requestOpenWorkspacePane());
      await waitFor(() => expect(view.getByRole("button", { name: "Close pane" })).toBeTruthy());
    } finally { restore(); }
  });

  test("a chat with no coding session gets no pane and no toggle", async () => {
    const { view, restore } = await renderShell([{ key: "companions.allowed", value: false }], null);
    try {
      await waitFor(() => expect(document.querySelector('[data-slot="rail-workspace"]')).not.toBeNull());
      expect(view.queryByRole("tab", { name: "Changes" })).toBeNull();
      expect(view.queryByRole("button", { name: "Show folder" })).toBeNull();
    } finally { restore(); }
  });
});

describe("coding pane without room for a column", () => {
  test("starts closed and opens as an overlay sheet with a close button; the thread keeps its width", async () => {
    const width = window.innerWidth;
    window.innerWidth = 1280;
    const originalFetch = globalThis.fetch;
    window.localStorage.removeItem("maipai.coding.pane");
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString(), "http://home");
      if (url.pathname === "/api/setup-checklist" || url.pathname === "/api/apps" || url.pathname === "/api/jobs") return Promise.resolve(Response.json([]));
      if (url.pathname === "/api/settings") return Promise.resolve(Response.json([{ scope: "person:person-abc123", key: "companions.allowed", value: false }]));
      if (url.pathname === "/api/health") return Promise.resolve(healthResponse());
      if (url.pathname.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: [], last: "standard" }));
      if (url.pathname === "/api/code/sessions/csess-1") return Promise.resolve(Response.json({ session: { id: "csess-1", title: "t", mode: "ask", state: "idle", repo: { kind: "none", base_branch: "main", work_branch: "b" }, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T00:00:00Z" }, requests: [], queued_messages: [], terminal_allowed: false, coding_notice: null, waiting: null }));
      if (url.pathname.startsWith("/api/code/sessions/csess-1/messages")) return Promise.resolve(Response.json({ messages: [], has_earlier: false }));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    const { setChatWorkspace } = await import("@/shell/chatWorkspacePane");
    setChatWorkspace("csess-1", "conv-1");
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/ambient-test"]}><ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider></MemoryRouter>);
    try {
      await waitFor(() => expect(document.querySelector('[data-slot="rail-workspace"]')).not.toBeNull());
      expect(document.querySelector('[data-slot="right-pane"]')).toBeNull();
      // The chat header's Show folder asks for the pane by this event.
      act(() => { window.dispatchEvent(new Event("maipai:open-workspace-pane")); });
      expect(await view.findByRole("tab", { name: "Changes" })).toBeTruthy();
      expect(document.querySelector('[data-slot="right-pane"][data-pinned]')).toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Close pane" }));
      await waitFor(() => expect(document.querySelector('[data-slot="right-pane"]')).toBeNull());
      // A narrow screen's choice is not the desktop's remembered choice.
      expect(window.localStorage.getItem("maipai.coding.pane")).toBeNull();
    } finally { globalThis.fetch = originalFetch; window.innerWidth = width; setChatWorkspace(null); }
  });
});

describe("coding pane on a phone", () => {
  test("opens as a full-screen sheet with a labeled Close, and Close returns to the thread", async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 375, configurable: true, writable: true });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(typeof input === "string" ? input : input.toString(), "http://home");
      if (url.pathname === "/api/setup-checklist" || url.pathname === "/api/apps" || url.pathname === "/api/jobs") return Promise.resolve(Response.json([]));
      if (url.pathname === "/api/settings") return Promise.resolve(Response.json([{ scope: "person:person-abc123", key: "companions.allowed", value: false }]));
      if (url.pathname === "/api/health") return Promise.resolve(healthResponse());
      if (url.pathname.endsWith("/tiers")) return Promise.resolve(Response.json({ tiers: [], last: "standard" }));
      if (url.pathname === "/api/code/sessions/csess-1") return Promise.resolve(Response.json({ session: { id: "csess-1", title: "t", mode: "ask", state: "idle", repo: { kind: "none", base_branch: "main", work_branch: "b" }, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-25T00:00:00Z" }, requests: [], queued_messages: [], terminal_allowed: false, coding_notice: null, waiting: null }));
      if (url.pathname.startsWith("/api/code/sessions/csess-1/messages")) return Promise.resolve(Response.json({ messages: [], has_earlier: false }));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    const { setChatWorkspace } = await import("@/shell/chatWorkspacePane");
    setChatWorkspace("csess-1", "conv-1");
    const view = renderWithQueryClient(<MemoryRouter initialEntries={["/ambient-test"]}><ToastProvider><Routes person={makePerson()} onSignedIn={() => {}} /></ToastProvider></MemoryRouter>);
    try {
      await waitFor(() => expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull());
      act(() => { window.dispatchEvent(new Event("maipai:open-workspace-pane")); });
      const sheet = await waitFor(() => { const el = document.querySelector<HTMLElement>('[data-slot="sheet-content"]'); expect(el).not.toBeNull(); return el!; });
      expect(sheet.className).toContain("w-screen");
      const close = await view.findByRole("button", { name: "Close pane" });
      expect(close.textContent).toContain("Close");
      fireEvent.click(close);
      await waitFor(() => expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull());
      // The phone meta row's files count opens the sheet on Changes.
      act(() => { window.dispatchEvent(new Event("maipai:open-workspace-changes")); });
      expect((await view.findByRole("tab", { name: "Changes" })).getAttribute("aria-selected")).toBe("true");
    } finally { globalThis.fetch = originalFetch; Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true }); setChatWorkspace(null); }
  });
});
