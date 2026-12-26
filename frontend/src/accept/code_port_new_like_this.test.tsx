// Phase 3 port P3: "New session like this" stays in chat. The chat's new-session dialog takes the same folder, mode and place the old screen read from the
// address, and the New session card (and Command N inside a coding thread) opens that dialog instead of navigating to /apps/code.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { Dialog, DialogContent } from "@maipai/ui/src/ui/dialog";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { api, type Roster } from "@/lib/api";
import { codeApi, type CodeSession } from "@/apps/code/codeApi";
import { NewSessionChoices } from "@/apps/code/NewSessionChoices";
import { NEW_SESSION_LIKE_EVENT, openNewSessionLike, type NewSessionLike } from "@/lib/newSessionLike";

const originalList = api.conversationListPage;
const originalCode = { list: codeApi.list };
const originalMatchMedia = window.matchMedia;
const originalFetch = globalThis.fetch;

function makePerson(): Roster {
  return { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null };
}

const source: CodeSession = {
  id: "csess-abc123", title: "Check every backup", mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z",
  repo: { kind: "hub_folder", path: "projects/garden", base_branch: "main", work_branch: "code/x" },
};

beforeEach(() => {
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  codeApi.list = (async () => [source]) as never;
});
afterEach(() => {
  cleanup();
  api.conversationListPage = originalList;
  Object.assign(codeApi, originalCode);
  window.matchMedia = originalMatchMedia;
  globalThis.fetch = originalFetch;
});

const Where = () => { const l = useLocation(); return <output data-testid="route">{l.pathname}{l.search}</output>; };

function renderChat() {
  api.conversationListPage = mock(async () => ({ next_cursor: null, items: [], needs_you_total: 0, archived_total: 0 })) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/api/settings/coding-access")) return Promise.resolve(Response.json({ allowed: true, can_create: true }));
    if (url.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready: true, reason: "ready", line: null, can_fix: true }));
    if (url.endsWith("/api/code/sessions/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (url.endsWith("/api/code/environments")) return Promise.resolve(Response.json({ environments: [], default_id: "hub" }));
    if (url.endsWith("/api/code/git-connections")) return Promise.resolve(Response.json({ connections: [] }));
    if (url.includes("/api/code/projects")) return Promise.resolve(Response.json({ path: "", folders: [] }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  return render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><Where /><ChatPage person={makePerson()} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
}

test("code_port_new_like_this: asking for a new session like one opens the chat dialog with its folder and mode filled", async () => {
  const view = renderChat();
  await waitFor(() => expect(codeApi.list).toBeTruthy());
  openNewSessionLike({ sessionId: "csess-abc123", mode: "plan", folder: "orchard" });
  await view.findByText("What should we build?");
  const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
  await waitFor(() => expect(within(dialog).getAllByText("Plans only").length).toBeGreaterThan(0));
  expect((dialog.querySelector('[data-slot="code-project-folder"]') as HTMLElement).textContent).toContain("orchard");
  expect(view.getByTestId("route").textContent).toBe("/chat");
});

test("code_port_new_like_this: with no folder or mode picked it takes them from the session it is like", async () => {
  const view = renderChat();
  openNewSessionLike({ sessionId: "csess-abc123" });
  await view.findByText("What should we build?");
  const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
  await waitFor(() => expect((dialog.querySelector('[data-slot="code-project-folder"]') as HTMLElement).textContent).toContain("garden"));
  expect(within(dialog).getAllByText("Asks first").length).toBeGreaterThan(0);
});

test("code_port_new_like_this: Start on the New session card inside chat asks for the dialog and does not leave the chat", () => {
  const heard: NewSessionLike[] = [];
  const listen = (e: Event) => heard.push((e as CustomEvent<NewSessionLike>).detail);
  window.addEventListener(NEW_SESSION_LIKE_EVENT, listen);
  try {
    const view = render(<MemoryRouter initialEntries={["/chat?conversation=c-1"]}><Dialog open><DialogContent><NewSessionChoices session={{ ...source, mode: "ask" }} onClose={() => {}} /></DialogContent></Dialog><Where /></MemoryRouter>);
    fireEvent.click(within(document.body).getByRole("button", { name: "Start" }));
    expect(heard).toEqual([{ sessionId: "csess-abc123", mode: "ask", folder: "garden" }]);
    expect(view.getByTestId("route").textContent).toBe("/chat?conversation=c-1");
  } finally { window.removeEventListener(NEW_SESSION_LIKE_EVENT, listen); }
});
