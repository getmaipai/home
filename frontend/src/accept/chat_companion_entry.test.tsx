import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { api, type Roster } from "@/lib/api";

function stubMatchMedia(matches: boolean): void {
  window.matchMedia = mock((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const ORIGINAL_MATCH_MEDIA = window.matchMedia;

beforeEach(() => {
  stubMatchMedia(false);
});

afterEach(() => {
  cleanup();
  window.matchMedia = ORIGINAL_MATCH_MEDIA;
});

function stubFetch(): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/conversations")) return Promise.resolve(new Response(JSON.stringify([]), { status: 200 }));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function makePerson(overrides: Partial<Roster> = {}): Roster {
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
    memorialized_at: null,
    hlc: "1788000000000:0:test",
    hasSecret: true,
    age_band: "adult",
    ...overrides,
    controls: overrides.controls ?? null,
  };
}


test("chat entry shows the companion name, none of the companion's other work, and a click asks the shell to open the companion panel", async () => {
  const originalActivity = api.companionActivity;
  const originalCompanions = api.companions;
  const originalSettings = api.settingsValues;
  const restoreFetch = stubFetch();
  api.companionActivity = async () => ({ activity: [{ id: "job-1", kind: "work", title: "Plan a garden", state: "running" }] }) as never;
  api.companions = async () => ({ default_id: "tessa", companions: [{ id: "tessa", name: "Tessa", tagline: "A thoughtful fox" }] }) as never;
  api.settingsValues = async () => [{ key: "persona.active_id", value: "tessa" }] as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={makePerson()} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
    const identities = await view.findAllByRole("button", { name: "Companion settings" });
    const identity = identities.find((button) => button.closest("header"))!;
    expect(identity).toHaveTextContent("Tessa");
    // PRESENCE-01: another chat's work never shows over this (empty) chat.
    expect(view.queryByText(/Plan a garden/)).toBeNull();
    expect(view.queryByRole("menu")).toBeNull();
    // The shell (Routes.tsx) listens for this event and opens the companion panel; the shell-level tabs are covered by large_text_chrome.test.tsx.
    let opened = 0;
    const onOpen = () => { opened += 1; };
    window.addEventListener("maipai:open-companion-pane", onOpen);
    try { fireEvent.click(identity); } finally { window.removeEventListener("maipai:open-companion-pane", onOpen); }
    expect(opened).toBe(1);
  } finally {
    api.companionActivity = originalActivity;
    api.companions = originalCompanions;
    api.settingsValues = originalSettings;
    restoreFetch();
  }
});
