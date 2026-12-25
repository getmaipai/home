import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { api, type Roster } from "@/lib/api";

const original = { list: api.conversationListPage, rename: api.renameConversation, pin: api.setConversationPinned };
const originalMatchMedia = window.matchMedia;

function stubMatchMedia(): void {
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

function makePerson(): Roster {
  return { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null };
}

beforeEach(() => { stubMatchMedia(); });
afterEach(() => { cleanup(); api.conversationListPage = original.list; api.renameConversation = original.rename; api.setConversationPinned = original.pin; window.matchMedia = originalMatchMedia; });

const row = (id: string, title: string) => ({ id, surface: "chat", title, created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: `s-${id}`, coding_session_state: "idle" });
const PLAIN = { id: "plain-chat", surface: "chat", title: "Plain chat", created_at: "2026-12-21T00:00:00Z", last_turn_at: "2026-12-21T00:00:00Z", coding_session_id: null, coding_session_state: null };

// CODE-09 readiness: when a coding session cannot start, the chat list says so in plain words: whether the engine and model, the workspace folder and the sandbox are each
// ready, what to do, and who to ask. A minor, or anyone Coding refuses, sees nothing new.
type Mode = "ok" | "workspace" | "all" | "adult_workspace" | "forbidden" | "error";
const checks = (bad: string[], detail: boolean) => [["engine_model", "Install the coding model in Settings, then AI and models."], ["workspace", "Make the Code work folder writable by Home, then try again."], ["sandbox", "Start the sandbox system on this computer."]].map(([id, line]) => ({ id, ok: !bad.includes(id!), line: !bad.includes(id!) || !detail ? null : line }));
function renderChat(mode: Mode, withCodeChat = true) {
  api.conversationListPage = mock(async (options: Record<string, unknown> = {}) => ({ next_cursor: null, items: !withCodeChat ? [PLAIN] : options.kind === "workspace" ? [row("c-old", "Fix the porch light")] : [row("c-old", "Fix the porch light"), PLAIN], needs_you_total: 0, archived_total: 0 })) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/conversations") && url.includes("/turns")) return Promise.resolve(Response.json([]));
    if (url.endsWith("/api/settings/coding-access")) return Promise.resolve(Response.json({ allowed: mode !== "forbidden", can_create: mode !== "forbidden" }));
    if (url.endsWith("/api/code/readiness")) {
      if (mode === "forbidden") return Promise.resolve(Response.json({ error: "Coding is not available to you." }, { status: 403 }));
      if (mode === "error") return Promise.resolve(Response.json({ error: "x" }, { status: 500 }));
      if (mode === "ok") return Promise.resolve(Response.json({ ready: true, reason: "ready", line: null, can_fix: true, checks: checks([], true) }));
      const admin = mode !== "adult_workspace";
      const bad = mode === "all" ? ["engine_model", "workspace", "sandbox"] : ["workspace"];
      return Promise.resolve(Response.json({ ready: false, reason: "folder", line: admin ? "Code is not ready. Make the Code work folder writable by Home, then try again." : "Code is not ready. Ask an admin to check it in Settings, Coding.", can_fix: admin, checks: checks(bad, admin) }));
    }
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", "/chat");
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={["/chat"]}><ChatPage person={makePerson()} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
  return { view, restore: () => { globalThis.fetch = originalFetch; } };
}
const noteOf = (view: ReturnType<typeof render>) => view.container.querySelector('[data-slot="code-not-ready"]') as HTMLElement | null;

test("code09-readiness: the work folder is not writable: the list names the workspace as the problem, says what to do and links to Repairs", async () => {
  const { view, restore } = renderChat("workspace");
  try {
    await view.findByText("Plain chat");
    await waitFor(() => expect(noteOf(view)).toBeTruthy());
    const note = within(noteOf(view)!);
    expect(note.getByText("Code is not ready")).toBeTruthy();
    expect(note.getByText("Engine and model: ready")).toBeTruthy();
    expect(note.getByText("Workspace: needs attention")).toBeTruthy();
    expect(note.getByText("Sandbox: ready")).toBeTruthy();
    expect(note.getByText("Make the Code work folder writable by Home, then try again.")).toBeTruthy();
    expect(note.getByRole("link", { name: "Open Repairs" }).getAttribute("href")).toBe("/repairs");
    expect(view.container.querySelector('[data-slot="chat-code-filter"]')?.textContent ?? "").not.toContain("New session");
  } finally { restore(); }
});

test("code09-readiness: every piece down is named, one line each", async () => {
  const { view, restore } = renderChat("all");
  try {
    await view.findByText("Plain chat");
    await waitFor(() => expect(noteOf(view)).toBeTruthy());
    const note = within(noteOf(view)!);
    for (const t of ["Engine and model: needs attention", "Workspace: needs attention", "Sandbox: needs attention"]) expect(note.getByText(t)).toBeTruthy();
    expect(note.getByText("Install the coding model in Settings, then AI and models.")).toBeTruthy();
    expect(note.getByText("Start the sandbox system on this computer.")).toBeTruthy();
  } finally { restore(); }
});

test("code09-readiness: an adult who is not an admin is told which piece and who to ask, with no fix detail and no Repairs link", async () => {
  const { view, restore } = renderChat("adult_workspace");
  try {
    await view.findByText("Plain chat");
    await waitFor(() => expect(noteOf(view)).toBeTruthy());
    const note = within(noteOf(view)!);
    expect(note.getByText("Workspace: needs attention")).toBeTruthy();
    expect(note.getByText("Ask an admin to check it in Settings, Coding.")).toBeTruthy();
    expect(note.queryByRole("link", { name: "Open Repairs" })).toBeNull();
    expect(noteOf(view)!.textContent).not.toContain("writable");
  } finally { restore(); }
});

test("code09-readiness: ready, refused or unreadable shows no note at all", async () => {
  for (const mode of ["ok", "forbidden", "error"] as const) {
    const { view, restore } = renderChat(mode);
    try {
      await view.findByText("Plain chat");
      await new Promise((r) => setTimeout(r, 150));
      expect(noteOf(view)).toBeNull();
    } finally { restore(); cleanup(); }
  }
});

test("code09-readiness: a chat list that has no coding chat and has not opened Code shows no note", async () => {
  const { view, restore } = renderChat("all", false);
  try {
    await view.findByText("Plain chat");
    await new Promise((r) => setTimeout(r, 150));
    expect(noteOf(view)).toBeNull();
  } finally { restore(); }
});
