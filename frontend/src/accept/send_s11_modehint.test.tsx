import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { codeApi } from "@/apps/code/codeApi";
import { api, type Roster } from "@/lib/api";
import { ChatAgeBandContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { clearModeChange, noteModeChange } from "@/shell/modeChangeHint";
import { resetPickStore, setPick } from "@/shell/composer/composerPick";
import { ChatWorkspaceFooter } from "@/shell/ChatWorkspaceFooter";

const original = { view: codeApi.view, context: codeApi.context, access: api.codingAccess, matchMedia: window.matchMedia };
const media = (phone: boolean) => ((query: string) => ({ matches: phone && /max-width/.test(query), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
const person = { id: "p1" } as unknown as Roster;
function mount(mode: string, state: string) {
  codeApi.view = (async () => ({ session: { id: "s1", mode, state, changes: { files: 0, additions: 0, deletions: 0 }, repo: { kind: "hub_folder", path: "projects/x" }, agent_kind: "codex" } })) as never;
  codeApi.context = (async () => ({ used_tokens: 1, window_tokens: 100, source: "engine" })) as never;
  api.codingAccess = (async () => ({ allowed: true, can_create: true })) as never;
  window.matchMedia = media(true);
  setChatWorkspace("s1", "c1");
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WakeWordPersonContext.Provider value={person}><ChatAgeBandContext.Provider value="adult"><ChatWorkspaceFooter /></ChatAgeBandContext.Provider></WakeWordPersonContext.Provider></QueryClientProvider>);
}
beforeEach(() => { setPick({ permission: "plan" }); });
afterEach(() => { cleanup(); resetPickStore(); clearModeChange(); setChatWorkspace(null); Object.assign(codeApi, { view: original.view, context: original.context }); api.codingAccess = original.access; window.matchMedia = original.matchMedia; });

describe("S11: the footer tells the truth about the mode", () => {
  test("a measure-first session shows its own mode, not the stored pick", async () => {
    const view = mount("measure_first", "idle");
    await waitFor(() => expect(view.container.querySelector("[data-fact=mode]")).not.toBeNull());
    expect(view.container.querySelector("[data-fact=mode]")?.textContent).toBe("Measures first");
  });
  test("an unattended session shows Works alone", async () => {
    const view = mount("unattended", "idle");
    await waitFor(() => expect(view.container.querySelector("[data-fact=mode]")).not.toBeNull());
    expect(view.container.querySelector("[data-fact=mode]")?.textContent).toBe("Works alone");
  });
  test("a change during a running turn says it applies from the next step; none while idle", async () => {
    const view = mount("ask", "working");
    await waitFor(() => expect(view.container.querySelector("[data-fact=mode]")).not.toBeNull());
    expect(view.queryByText("A change applies from the next step")).toBeNull();
    act(() => noteModeChange("s1", true));
    expect(view.getByText("A change applies from the next step")).toBeTruthy();
    view.unmount();
    clearModeChange();
    const idle = mount("ask", "idle");
    await waitFor(() => expect(idle.container.querySelector("[data-fact=mode]")).not.toBeNull());
    act(() => noteModeChange("s1", false));
    expect(idle.queryByText("A change applies from the next step")).toBeNull();
  });
});
