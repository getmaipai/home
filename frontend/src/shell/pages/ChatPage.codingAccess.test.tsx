// The chat page asks for the person's Code sessions only when Coding is available to them; with Coding off the hub answers 403 and the console logged it.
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

const CONVERSATION = { id: "conv-access1", title: "Garden plans", surface: "chat", status: "open", created_at: "2026-10-06T00:00:00Z", pinned: false };
const person = (): Roster => ({ id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, controls: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult" } as Roster);

async function open(allowed: boolean): Promise<string[]> {
  const paths: string[] = [];
  (window as unknown as { happyDOM?: { setURL(u: string): void } }).happyDOM?.setURL("http://localhost/chat?conversation=conv-access1");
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
  render(<QueryClientProvider client={client}><IncognitoProvider><TooltipProvider><MemoryRouter initialEntries={["/chat?conversation=conv-access1"]}><ChatPage person={person()} /></MemoryRouter></TooltipProvider></IncognitoProvider></QueryClientProvider>);
  await waitFor(() => expect(paths).toContain("/api/settings/coding-access"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  return paths;
}

describe("chat page and Code access", () => {
  test("with Coding off the Code sessions are not requested", async () => {
    expect(await open(false)).not.toContain("/api/code/sessions");
  });
  test("with Coding off the Code readiness check is not requested, so the console shows no 403", async () => {
    expect(await open(false)).not.toContain("/api/code/readiness");
  });
  test("with Coding on the Code sessions are requested", async () => {
    const paths = await open(true);
    await waitFor(() => expect(paths).toContain("/api/code/sessions"));
  });
});
