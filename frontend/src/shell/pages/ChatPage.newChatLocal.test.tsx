// ChatPage: which choice answers in a new chat.
// Owner decision 2027-01-01: every new, empty chat starts on Local, however it was reached; a chat that is already open keeps its pick.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useNavigate, type NavigateFunction } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { DEFAULT_PICK, getPick, loadPick, resetPickStore, setPick } from "@/shell/composer/composerPick";
import { IncognitoProvider } from "@/shell/incognitoContext";
import type { Roster } from "@/lib/api";

const ORIGINAL_MATCH_MEDIA = window.matchMedia;
const original = globalThis.fetch;
beforeEach(() => {
  window.matchMedia = mock((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
afterEach(() => { (window as unknown as { happyDOM?: { setURL(u: string): void } }).happyDOM?.setURL("http://localhost/"); cleanup(); window.matchMedia = ORIGINAL_MATCH_MEDIA; globalThis.fetch = original; });

const CONVERSATION = { id: "conv-access1", title: "Garden plans", surface: "chat", status: "open", created_at: "2026-10-06T00:00:00Z", pinned: false };
const person = (): Roster => ({ id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, controls: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult" } as Roster);

const CLAUDE = { kind: "code", agent: "claude-code", model: "sonnet", effort: "medium" } as const;
let go: NavigateFunction;
function Nav() { go = useNavigate(); return null; }
async function openAt(url: string): Promise<void> {
  const paths: string[] = []; const allowed = true;
  (window as unknown as { happyDOM?: { setURL(u: string): void } }).happyDOM?.setURL(`http://localhost${url}`);
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = new URL(typeof input === "string" ? input : input.toString(), "http://hub.example.com").pathname;
    paths.push(path);
    if (path === "/api/settings/coding-access") return Promise.resolve(Response.json({ allowed, can_create: allowed }));
    if (path === "/api/code/readiness") return Promise.resolve(allowed ? Response.json({ ready: true, reason: "ready", line: null, can_fix: false, computer: "Hub", model_name: null }) : Response.json({ error: "Not allowed" }, { status: 403 }));
    if (path === "/api/code/sessions") return Promise.resolve(allowed ? Response.json([]) : Response.json({ error: "Not allowed" }, { status: 403 }));
    if (path.endsWith("/turns")) return Promise.resolve(Response.json([]));
    if (path === "/api/conversations/conv-access1") return Promise.resolve(Response.json(CONVERSATION));
    if (path === "/api/conversations") return Promise.resolve(Response.json([CONVERSATION]));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><IncognitoProvider><TooltipProvider><MemoryRouter initialEntries={[url]}><ChatPage person={person()} /><Nav /></MemoryRouter></TooltipProvider></IncognitoProvider></QueryClientProvider>);
  await waitFor(() => expect(paths).toContain("/api/settings/coding-access"));
  await new Promise((resolve) => setTimeout(resolve, 300));
}

describe("a new chat starts on Local", () => {
  // The tab has been in use: this person's pick is loaded and the last chat was answered by Claude.
  beforeEach(() => { resetPickStore(); loadPick("person-abc123", true); });
  afterEach(() => resetPickStore());
  test("arriving at an empty chat (rail icon, /chat, project new chat) drops the last chat's Claude pick", async () => {
    setPick({ choice: CLAUDE, permission: "plan" });
    await openAt("/chat");
    await waitFor(() => expect(getPick().choice).toEqual(DEFAULT_PICK.choice));
    expect(getPick().permission).toBe("plan");
  });
  test("a pick made in the new, empty chat holds", async () => {
    await openAt("/chat");
    setPick({ choice: CLAUDE });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getPick().choice).toEqual(CLAUDE);
  });
  test("leaving an open chat for the empty one (the rail, or its delete) starts on Local", async () => {
    await openAt("/chat?conversation=conv-access1");
    setPick({ choice: CLAUDE });
    go("/chat");
    await waitFor(() => expect(getPick().choice).toEqual(DEFAULT_PICK.choice));
  });
  test("opening a chat that already exists leaves the pick alone", async () => {
    setPick({ choice: CLAUDE });
    await openAt("/chat?conversation=conv-access1");
    expect(getPick().choice).toEqual(CLAUDE);
  });
});
