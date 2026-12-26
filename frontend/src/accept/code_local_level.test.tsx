import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { codeApi } from "@/apps/code/codeApi";
import { api, type Roster } from "@/lib/api";
import { ChatAgeBandContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { resetPickStore } from "@/shell/composer/composerPick";
import { ChatWorkspaceFooter } from "@/shell/ChatWorkspaceFooter";

// I9: a local coder session on Max always shows its Level on a phone, even when the hub offers fewer levels than the session holds.
const real = { view: codeApi.view, context: codeApi.context, tiers: codeApi.tiers, access: api.codingAccess, matchMedia: window.matchMedia };
afterEach(() => {
  cleanup(); resetPickStore(); setChatWorkspace(null);
  Object.assign(codeApi, { view: real.view, context: real.context, tiers: real.tiers });
  api.codingAccess = real.access; window.matchMedia = real.matchMedia;
});
const phone = ((query: string) => ({ matches: /max-width/.test(query), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

function mount(sessionTier: string, offered: string[]) {
  codeApi.view = (async () => ({ session: { id: "s1", mode: "ask", tier: sessionTier, changes: { files: 0, additions: 0, deletions: 0 }, repo: { kind: "hub_folder", path: "projects/bramble-notes" }, agent_kind: "local" } })) as never;
  codeApi.context = (async () => ({ used_tokens: 10, window_tokens: 100, source: "engine" })) as never;
  codeApi.tiers = (async () => ({ tiers: offered, last: "standard" })) as never;
  window.matchMedia = phone;
  api.codingAccess = (async () => ({ allowed: true, can_create: true })) as never;
  setChatWorkspace("s1", "c1");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><WakeWordPersonContext.Provider value={{ id: "p1" } as unknown as Roster}><ChatAgeBandContext.Provider value="adult"><ChatWorkspaceFooter /></ChatAgeBandContext.Provider></WakeWordPersonContext.Provider></QueryClientProvider>);
}
const level = (view: ReturnType<typeof mount>) => waitFor(() => { const el = view.container.querySelector("[data-slot=phone-meta] [data-fact=level]"); if (!el) throw new Error("no level"); return el; });

describe("I9: Level of a local coder session", () => {
  test("on Max with only Standard offered, the meta row still names Max", async () => {
    const view = mount("max", ["standard"]);
    expect((await level(view)).textContent).toContain("Max");
  });
  test("on Max with all three offered, the menu lists Standard, Boost and Max", async () => {
    const view = mount("max", ["standard", "boost", "max"]);
    const el = await level(view);
    expect(el.textContent).toContain("Max");
    fireEvent.pointerDown(el.querySelector("button")!, { button: 0, ctrlKey: false });
    for (const name of [/Standard/, /Boost/, /Max/]) expect(await view.findByRole("menuitemradio", { name })).toBeTruthy();
  });
  test("on Standard with only Standard offered, no Level shows", async () => {
    const view = mount("standard", ["standard"]);
    await waitFor(() => expect(view.container.querySelector("[data-slot=phone-meta-row]")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(view.container.querySelector("[data-fact=level]")).toBeNull();
  });
});
