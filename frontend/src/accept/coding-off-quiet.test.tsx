import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatWorkspaceControls } from "@/shell/ChatWorkspaceControls";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { api, type Roster } from "@/lib/api";

// Decision 20: a person without coding never sees coding, and the client never asks for it (the server refusing stays, but a 403 on page load means the client asked).
const original = { list: api.conversationListPage };
const originalMatchMedia = window.matchMedia;
const originalFetch = globalThis.fetch;
const seen: string[] = [];

const person = (age_band: "child" | "teen" | "adult", role: "member" | "owner"): Roster => ({ id: "person-abc123", display_name: "Nova", nickname: null, role, avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", age_band } as unknown as Roster);

beforeEach(() => {
  seen.length = 0;
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [{ id: "t1", surface: "chat", title: "Cat names", created_at: "2026-12-25T10:00:00.000Z", last_turn_at: "2026-12-25T10:05:00.000Z", coding_session_id: null, preview: "A name for the cat" }] })) as never;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = new URL(typeof input === "string" ? input : input.toString(), "http://hub.example.com").pathname;
    seen.push(path);
    if (path === "/api/settings/coding-access") return Promise.resolve(Response.json({ allowed: false, can_create: false }));
    if (path.startsWith("/api/code/")) return Promise.resolve(Response.json({ error: "forbidden" }, { status: 403 }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
});
afterEach(() => { cleanup(); api.conversationListPage = original.list; window.matchMedia = originalMatchMedia; globalThis.fetch = originalFetch; });

for (const [label, who] of [["child", person("child", "member")], ["teen", person("teen", "member")], ["adult with coding off", person("adult", "member")]] as const) {
  test(`${label}: no coding control, and no coding request on load`, async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={who} /><ChatWorkspaceControls part="actions" /><ChatWorkspaceControls part="title" /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
    await waitFor(() => expect(view.getByText("Cat names")).toBeTruthy());
    await waitFor(() => expect(seen.length).toBeGreaterThan(3));
    const text = view.container.textContent ?? "";
    expect(text).not.toMatch(/Workspace|New session|Needs you/);
    expect(view.container.querySelector('[data-slot="filter-menu"], [data-slot="new-session"], [data-slot="sidebar-usage"]')).toBeNull();
    expect(seen.filter((path) => path.startsWith("/api/code/"))).toEqual([]);
  });
}
