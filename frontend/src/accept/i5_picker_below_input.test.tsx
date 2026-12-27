import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { render } from "@testing-library/react";
import { codeApi } from "@/apps/code/codeApi";
import { api, type Roster } from "@/lib/api";
import { ChatAgeBandContext, ThinkingModeCapabilityContext, ThinkingModeContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { resetPickStore, setPick } from "@/shell/composer/composerPick";
import { ComposerSlot } from "@/shell/composer/ComposerSlot";
import { ChatWorkspaceFooter } from "@/shell/ChatWorkspaceFooter";

// I5: with a coding session open on a wide screen the worker, model and effort choice sits in the row under the input (beside the folder strip), whole, never squeezed inside the input row.
const NOOP: ChatModelAdapter = { async *run() { yield { content: [] }; } };
const person = { id: "p-i5", role: "adult" } as unknown as Roster;
const original = { view: codeApi.view, context: codeApi.context, messagePage: codeApi.messagePage, access: api.codingAccess, matchMedia: window.matchMedia };

function Harness() {
  const runtime = useLocalRuntime(NOOP, { initialMessages: [] });
  return (
    <MemoryRouter>
      <AssistantRuntimeProvider runtime={runtime}>
        <WakeWordPersonContext.Provider value={person}>
          <ChatAgeBandContext.Provider value="adult">
            <ThinkingModeContext.Provider value={{ mode: "instant", setMode: () => {} }}>
              <ThinkingModeCapabilityContext.Provider value="switchable">
                <div data-testid="input-row"><ComposerSlot /></div>
                <ChatWorkspaceFooter />
              </ThinkingModeCapabilityContext.Provider>
            </ThinkingModeContext.Provider>
          </ChatAgeBandContext.Provider>
        </WakeWordPersonContext.Provider>
      </AssistantRuntimeProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  resetPickStore(); localStorage.clear();
  window.matchMedia = (() => ({ matches: false, media: "", onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  api.codingAccess = (async () => ({ allowed: true, can_create: true })) as never;
  codeApi.view = (async () => ({ session: { id: "s1", mode: "ask", changes: { files: 1, additions: 1, deletions: 0 }, repo: { kind: "hub_folder", path: "projects/bramble-notes" }, agent_kind: "local" } })) as never;
  codeApi.context = (async () => ({ used_tokens: 10, window_tokens: 100, source: "engine" })) as never;
  codeApi.messagePage = (async () => ({ messages: [], has_more: false })) as never;
  setChatWorkspace("s1", "c1");
});
afterEach(() => { cleanup(); setChatWorkspace(null); Object.assign(codeApi, { view: original.view, context: original.context, messagePage: original.messagePage }); api.codingAccess = original.access; window.matchMedia = original.matchMedia; });

describe("I5 picker below the input", () => {
  test("wide, session open: the worker picker is in the footer row, not in the input row, and shows the full words", async () => {
    const view = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Harness /></QueryClientProvider>);
    setPick({ choice: { kind: "code", agent: "local", model: "standard", effort: "high" } });
    await waitFor(() => expect(view.container.querySelector("[data-slot=composer-picker-host] [data-slot=model-selector-trigger]")).not.toBeNull());
    expect(view.getByTestId("input-row").querySelector("[data-slot=model-selector-trigger]")).toBeNull();
    const text = view.container.querySelector("[data-slot=composer-picker-host]")!.textContent ?? "";
    expect(text).toContain("Local coder");
    expect(text).not.toContain("\u2026");
  });
});
