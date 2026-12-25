// CHAT-PHONE-SHEET-01: the phone's menu drawer lists Chat's own rows, New chat and the conversations, the way Code and Files do.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { useState, type ReactNode } from "react";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { ChatPage } from "@/shell/pages/ChatPage";
import { IncognitoProvider } from "@/shell/incognitoContext";
import { DrawerSectionsContext } from "@/shell/drawerSections";
import type { Roster } from "@/lib/api";

const ORIGINAL_MATCH_MEDIA = window.matchMedia;
const original = globalThis.fetch;
beforeEach(() => {
  window.matchMedia = mock((query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); window.matchMedia = ORIGINAL_MATCH_MEDIA; globalThis.fetch = original; });

const person = (): Roster => ({ id: "person-abc123", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-abc123", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00Z" } as unknown as Roster);

function Drawer({ children }: { children: ReactNode }) {
  const [sections, setSections] = useState<ReactNode>(null);
  return <DrawerSectionsContext.Provider value={setSections}><div data-testid="drawer">{sections}</div>{children}</DrawerSectionsContext.Provider>;
}

describe("Chat's rows in the phone menu drawer", () => {
  test("the drawer lists New chat and each saved conversation by title", async () => {
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const path = new URL(typeof input === "string" ? input : input.toString(), "http://hub.example.com").pathname;
      if (path === "/api/conversations") return Promise.resolve(Response.json({ items: [
        { id: "conv-1", title: "Dinner ideas", surface: "chat", created_at: "2026-12-01T10:00:00Z", last_turn_at: "2026-12-02T10:00:00Z", archived: false },
        { id: "conv-2", title: "Trip to Lisbon", surface: "chat", created_at: "2026-12-01T09:00:00Z", last_turn_at: "2026-12-01T09:30:00Z", archived: false },
      ], next_cursor: null }));
      if (path.endsWith("/turns")) return Promise.resolve(Response.json({ turns: [], has_more: false, next_cursor: null }));
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as unknown as typeof fetch;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><IncognitoProvider><TooltipProvider><MemoryRouter initialEntries={["/chat"]}><Drawer><ChatPage person={person()} /></Drawer></MemoryRouter></TooltipProvider></IncognitoProvider></QueryClientProvider>);
    const drawer = await waitFor(() => {
      const node = view.getByTestId("drawer").querySelector('[data-slot="section-sidebar-drawer"]');
      expect(node).not.toBeNull();
      expect(node?.textContent).toContain("Dinner ideas");
      return node as HTMLElement;
    });
    const labels = Array.from(drawer.querySelectorAll("a")).map((a) => a.textContent?.trim());
    expect(labels[0]).toBe("New chat");
    expect(labels).toContain("Dinner ideas");
    expect(labels).toContain("Trip to Lisbon");
    // A row is a button-like link: it opens the chat in place instead of leaving the page.
    const row = Array.from(drawer.querySelectorAll("a")).find((a) => a.textContent?.includes("Trip to Lisbon"))!;
    expect(fireEvent.click(row)).toBe(false);
  });
});
