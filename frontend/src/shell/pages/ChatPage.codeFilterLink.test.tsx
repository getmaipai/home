// CODE-08 step 7: the old Code link lands on /chat?kind=workspace. That address opens the chat list with the Code filter already chosen
// (it used to be ignored, so the notice "your sessions are in the Code filter" sent people to All chats).
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { IncognitoProvider } from "@/shell/incognitoContext";
import type { Roster } from "@/lib/api";

const ORIGINAL_MATCH_MEDIA = window.matchMedia;
const original = globalThis.fetch;
beforeEach(() => {
  window.matchMedia = mock((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
afterEach(() => { (window as unknown as { happyDOM?: { setURL(u: string): void } }).happyDOM?.setURL("http://localhost/"); cleanup(); window.matchMedia = ORIGINAL_MATCH_MEDIA; globalThis.fetch = original; });

const person = (): Roster => ({ id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", age_band: "adult" } as unknown as Roster);

async function open(url: string) {
  const urls: string[] = [];
  (window as unknown as { happyDOM?: { setURL(u: string): void } }).happyDOM?.setURL(`http://localhost${url}`);
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const href = typeof input === "string" ? input : input.toString();
    urls.push(href);
    const path = new URL(href, "http://hub.example.com").pathname;
    if (path === "/api/settings/coding-access") return Promise.resolve(Response.json({ allowed: true, can_create: true }));
    if (path === "/api/code/sessions") return Promise.resolve(Response.json([]));
    if (path === "/api/conversations") return Promise.resolve(Response.json([]));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><IncognitoProvider><TooltipProvider><MemoryRouter initialEntries={[url]}><ChatPage person={person()} /></MemoryRouter></TooltipProvider></IncognitoProvider></QueryClientProvider>);
  await new Promise((resolve) => setTimeout(resolve, 400));
  return { view, urls };
}

describe("the Code filter link", () => {
  test("/chat?kind=workspace opens the workspace list and asks the hub for it; no All chats or Code buttons are drawn (decision 24)", async () => {
    const { view, urls } = await open("/chat?kind=workspace");
    await waitFor(() => expect(urls.some((url) => url.startsWith("/api/conversations") && url.includes("kind=workspace"))).toBe(true));
    expect(view.queryByRole("button", { name: "All chats" })).toBeNull();
    expect(urls.some((url) => url.startsWith("/api/conversations") && url.includes("kind=workspace"))).toBe(true);
  });
  test("a plain /chat has no Code button", async () => {
    const { view } = await open("/chat");
    expect(view.queryByRole("button", { name: "Code" })).toBeNull();
  });
  test("a temporary (Try) chat hides the filter, so the link must not leave the list filtered with no way to undo it", async () => {
    const { urls } = await open("/chat?kind=workspace&try=cosmo");
    expect(urls.some((url) => url.startsWith("/api/conversations") && url.includes("kind=workspace"))).toBe(false);
  });
});
