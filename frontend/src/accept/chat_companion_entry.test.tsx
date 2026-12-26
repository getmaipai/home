import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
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


test("the New screen has no companion pill and shows none of the companion's other work", async () => {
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
    // New screen (the hero names the companion): no companion pill in the header, and another chat's work never shows over this empty chat.
    await view.findAllByRole("button", { name: "Conversation actions" });
    expect(view.queryByRole("button", { name: "Companion settings" })).toBeNull();
    expect(view.queryByText(/Plan a garden/)).toBeNull();
    expect(view.queryByRole("menu")).toBeNull();
    // The pill's name, its click asking the shell to open the companion panel, and its ring on an existing chat: chat_companion_pill.test.tsx.
  } finally {
    api.companionActivity = originalActivity;
    api.companions = originalCompanions;
    api.settingsValues = originalSettings;
    restoreFetch();
  }
});
