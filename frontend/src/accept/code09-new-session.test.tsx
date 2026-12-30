import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { ChatHeaderDataProvider } from "@/apps/chat/chatHeaderData";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { AmbientRingProvider } from "@/shell/ambientRing";
import { api, type Roster } from "@/lib/api";
import { codeApi } from "@/apps/code/codeApi";
import { resetPickStore, setPick } from "@/shell/composer/composerPick";

const original = { list: api.conversationListPage, rename: api.renameConversation, pin: api.setConversationPinned };
const asked: Array<Record<string, unknown>> = [];
const originalMatchMedia = window.matchMedia;

function stubMatchMedia(): void {
  window.matchMedia = mock(() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

function makePerson(): Roster {
  return { id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult", controls: null };
}


const originalCode = { create: codeApi.create, setMode: codeApi.setMode, send: codeApi.send, conversation: codeApi.conversation, createForConversation: codeApi.createForConversation };
const created: Array<{ title: string; tier: string; repo: unknown }> = [];
const modes: string[] = [];
const sent: string[] = [];
const picks: unknown[] = [];

beforeEach(() => {
  stubMatchMedia(); asked.length = 0; created.length = 0; modes.length = 0; sent.length = 0; picks.length = 0; resetPickStore();
  codeApi.create = (async (title: string, tier: string, repo?: unknown, _env?: string, _folder?: string, picked?: unknown) => { picks.push(picked); created.push({ title, tier, repo }); return { id: "csess-new123" } as never; }) as never;
  codeApi.setMode = (async (_id: string, mode: string) => { modes.push(mode); return {} as never; }) as never;
  codeApi.send = (async (_id: string, text: string) => { sent.push(text); return {} as never; }) as never;
  codeApi.conversation = (async () => ({ conversation_id: "c-fresh" })) as never;
});
afterEach(() => {
  cleanup();
  api.conversationListPage = original.list;
  api.renameConversation = original.rename;
  api.setConversationPinned = original.pin;
  Object.assign(codeApi, originalCode);
  window.matchMedia = originalMatchMedia;
});

// CODE-09 (new session from the chat): the chat's Code filter starts a coding session itself, with a folder choice that can import a folder and a mode choice,
// and lands in the new session's chat. Nobody takes a trip to the old Code screen.
const row = (id: string, title: string) => ({ id, surface: "chat", title, created_at: "2026-12-22T00:00:00Z", last_turn_at: "2026-12-22T00:00:00Z", coding_session_id: `s-${id}`, coding_session_state: "idle" });
const PLAIN = { id: "plain-chat", surface: "chat", title: "Plain chat", created_at: "2026-12-21T00:00:00Z", last_turn_at: "2026-12-21T00:00:00Z", coding_session_id: null, coding_session_state: null };

type Readiness = "ready" | "forbidden" | "not_ready" | "error";
const Where = () => { const l = useLocation(); return <output data-testid="route">{l.pathname}{l.search}</output>; };
function renderChat(readiness: Readiness | boolean, path = "/chat") {
  const mode: Readiness = readiness === true ? "ready" : readiness === false ? "forbidden" : readiness;
  api.conversationListPage = mock(async (options: Record<string, unknown> = {}) => { asked.push(options); return options.kind === "workspace" ? { next_cursor: null, items: [row("c-old", "Fix the porch light")], needs_you_total: 0, archived_total: 0 } : { next_cursor: null, items: [row("c-old", "Fix the porch light"), PLAIN] }; }) as never;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/conversations") && url.includes("/turns")) return Promise.resolve(Response.json([]));
    if (url.endsWith("/api/conversations/c-fresh")) return Promise.resolve(Response.json({ ...PLAIN, id: "c-fresh", title: "Tidy the garage notes" }));
    if (url.endsWith("/api/settings/coding-access")) return Promise.resolve(Response.json({ allowed: mode !== "forbidden", can_create: mode !== "forbidden" }));
    if (url.endsWith("/api/code/readiness") && mode === "forbidden") return Promise.resolve(Response.json({ error: "Coding is not available to you." }, { status: 403 }));
    if (url.endsWith("/api/code/readiness") && mode === "error") return Promise.resolve(Response.json({ error: "x" }, { status: 500 }));
    if (url.endsWith("/api/code/readiness") && mode === "not_ready") return Promise.resolve(Response.json({ ready: false, reason: "engine", line: "Code is not ready.", can_fix: false }));
    if (url.endsWith("/api/code/readiness")) return Promise.resolve(Response.json({ ready: true, reason: "ready", line: null, can_fix: true }));
    if (url.endsWith("/api/code/sessions/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (url.endsWith("/api/code/environments")) return Promise.resolve(Response.json({ environments: [], default_id: "hub" }));
    if (url.endsWith("/api/code/git-connections")) return Promise.resolve(Response.json({ connections: [] }));
    if (url.includes("/api/code/projects")) return Promise.resolve(Response.json({ path: "", folders: [] }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  window.history.replaceState({}, "", path);
  localStorage.setItem("maipai.chat.rail-collapsed", "0");
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><AmbientRingProvider><TooltipProvider><ChatHeaderDataProvider><MemoryRouter initialEntries={[path]}><Where /><ChatPage person={makePerson()} /></MemoryRouter></ChatHeaderDataProvider></TooltipProvider></AmbientRingProvider></IncognitoProvider></QueryClientProvider>);
  return { view, restore: () => { globalThis.fetch = originalFetch; } };
}

test("code09-new-session: the Code filter has a New session button that opens the form with a folder choice that can import, and the agent's mode", async () => {
  const { view, restore } = renderChat(true);
  try {
    await view.findByText("Plain chat");
    fireEvent.click(await view.findByRole("button", { name: "New session" }));
    await view.findByText("What should we build?");
    const folder = document.querySelector('[data-slot="code-project-folder"]') as HTMLElement;
    expect(folder).toBeTruthy();
    fireEvent.click(folder);
    await within(document.body).findByRole("button", { name: "Upload a folder" });
    expect(within(document.body).getByRole("button", { name: "Upload an archive" })).toBeTruthy();
    expect(within(document.body).getAllByText("Asks first").length).toBeGreaterThan(0);
  } finally { restore(); }
});

test("code09-new-session: sending starts the session on the chosen mode and opens its chat, never the old Code screen", async () => {
  const { view, restore } = renderChat(true);
  try {
    await view.findByText("Plain chat");
    fireEvent.click(await view.findByRole("button", { name: "New session" }));
    await view.findByText("What should we build?");
    // The chat page's own composer also says "Asks first" (the agent picker), so the mode control is the one inside the New session dialog.
    const trigger = within(document.querySelector('[role="dialog"]') as HTMLElement).getAllByText("Asks first")[0]!;
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(trigger);
    // The chat page's own composer has a hidden mode menu with the same words; the dialog's list is the one inside the dialog.
    const choice = (await within(document.querySelector('[role="dialog"]') as HTMLElement).findAllByText("Plans only"))[0]!;
    fireEvent.click(choice);
    const composer = document.querySelector('[role="dialog"] textarea') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "Tidy the garage notes" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    await waitFor(() => expect(created.length).toBe(1));
    expect(created[0]!.title).toBe("Tidy the garage notes");
    await waitFor(() => expect(sent).toEqual(["Tidy the garage notes"]));
    expect(modes).toEqual(["plan"]);
    await waitFor(() => expect(view.queryByText("What should we build?")).toBeNull());
    expect(window.location.pathname.startsWith("/apps/code")).toBe(false);
  } finally { restore(); }
});

test("code09-new-session: Codex picked in the composer starts a Codex session, not a local one (PREP-34)", async () => {
  const { view } = renderChat("ready", "/chat?view=code");
  fireEvent.click(await view.findByRole("button", { name: "New session" }));
  const composer = await within(await view.findByRole("dialog")).findByRole("textbox");
  setPick({ choice: { kind: "code", agent: "codex", model: "model-a", effort: "high" } });
  fireEvent.change(composer, { target: { value: "Tidy the garage notes" } });
  fireEvent.keyDown(composer, { key: "Enter" });
  await waitFor(() => expect(sent).toEqual(["Tidy the garage notes"]));
  expect(picks).toEqual([{ worker: "codex", modelId: "model-a", effort: "high" }]);
});

test("code09-new-session: no button when the hub says coding is not allowed for this person", async () => {
  const { view, restore } = renderChat(false);
  try {
    await view.findByText("Plain chat");
    expect(view.queryByRole("button", { name: "New session" })).toBeNull();
  } finally { restore(); }
});

const openForm = async (view: ReturnType<typeof render>) => {
  await view.findByText("Plain chat");
  fireEvent.click(await view.findByRole("button", { name: "New session" }));
  await view.findByText("What should we build?");
};
const sendTask = async (text: string) => {
  const composer = document.querySelector('[role="dialog"] textarea') as HTMLTextAreaElement;
  fireEvent.change(composer, { target: { value: text } });
  fireEvent.keyDown(composer, { key: "Enter" });
};

test("code09-new-session: no button when readiness says not ready, or cannot be read", async () => {
  for (const mode of ["not_ready", "error"] as const) {
    const { view, restore } = renderChat(mode);
    try {
      await view.findByText("Plain chat");
      await new Promise((r) => setTimeout(r, 150));
      expect(view.queryByRole("button", { name: "New session" })).toBeNull();
    } finally { restore(); cleanup(); }
  }
});

test("code09-new-session: the new-session shortcut with the form open never leaves the chat", async () => {
  const { view, restore } = renderChat("ready");
  try {
    await openForm(view);
    fireEvent.keyDown(window, { key: "o", metaKey: true, shiftKey: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(view.getByTestId("route").textContent).toBe("/chat");
    expect(view.getByText("What should we build?")).toBeTruthy();
  } finally { restore(); }
});

test("code09-new-session: with another chat open the form still starts a NEW session, never a workspace on that chat", async () => {
  const attached: string[] = [];
  codeApi.createForConversation = (async (id: string) => { attached.push(id); return { coding_session_id: "csess-x" } as never; }) as never;
  const { view, restore } = renderChat("ready", "/chat?conversation=c-old");
  try {
    await openForm(view);
    await sendTask("Sort the recipes");
    await waitFor(() => expect(created.length).toBe(1));
    expect(attached).toEqual([]);
  } finally { restore(); }
});

test("code09-new-session: when starting fails after the session was made, a retry reuses it and says what to do", async () => {
  let failOnce = true;
  codeApi.send = (async (_id: string, text: string) => { if (failOnce) { failOnce = false; throw new Error("down"); } sent.push(text); return {} as never; }) as never;
  const { view, restore } = renderChat("ready");
  try {
    await openForm(view);
    await sendTask("Tidy the shed notes");
    await view.findByText("The session was made but its first message did not go. Send again to continue.");
    await sendTask("Tidy the shed notes");
    await waitFor(() => expect(sent).toEqual(["Tidy the shed notes"]));
    expect(created.length).toBe(1);
  } finally { restore(); }
});
