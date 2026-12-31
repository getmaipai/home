import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ChatAgeBandContext, ThinkingModeCapabilityContext, ThinkingModeContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { ComposerSlot, useComposerSlashCommands } from "@/shell/composer/ComposerSlot";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { resetPickStore } from "@/shell/composer/composerPick";
import type { Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const NOOP: ChatModelAdapter = { async *run() { yield { content: [] }; } };
const realFetch = globalThis.fetch;
const person = { id: "p-test", role: "adult" } as unknown as Roster;

function Commands() {
  const commands = useComposerSlashCommands();
  return <p data-testid="cmds">{commands ? commands.map((c) => c.label).join(" ") : "none"}</p>;
}
function Harness() {
  const runtime = useLocalRuntime(NOOP, { initialMessages: [] });
  return (
    <MemoryRouter>
      <AssistantRuntimeProvider runtime={runtime}>
        <WakeWordPersonContext.Provider value={person}>
          <ChatAgeBandContext.Provider value="adult">
            <ThinkingModeContext.Provider value={{ mode: "instant", setMode: () => {} }}>
              <ThinkingModeCapabilityContext.Provider value="switchable">
                <ComposerSlot /><Commands />
              </ThinkingModeCapabilityContext.Provider>
            </ThinkingModeContext.Provider>
          </ChatAgeBandContext.Provider>
        </WakeWordPersonContext.Provider>
      </AssistantRuntimeProvider>
    </MemoryRouter>
  );
}
const serve = (allowed: boolean) => { globalThis.fetch = mock((input: RequestInfo | URL) => Promise.resolve(String(input).includes("coding-access") ? Response.json({ allowed, can_create: allowed }) : Response.json({}))) as unknown as typeof fetch; };

beforeEach(() => { resetPickStore(); localStorage.clear(); });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("composer wiring", () => {
  test("coding on: the picker, its own permission control and the five slash commands", async () => {
    serve(true);
    const view = renderWithQueryClient(<Harness />);
    expect(await view.findByRole("button", { name: "Who answers: Local Standard" })).toBeTruthy();
    // PREP-42: permissions is its own control beside the picker, for Local too.
    expect(view.getByRole("button", { name: "Session mode" })).toBeTruthy();
    expect(view.getByTestId("cmds").textContent).toBe("/mode /model /stop /new /plan");
  });

  test("coding off: only the Answer style control, no picker, no permissions, no slash commands, no coding word", async () => {
    serve(false);
    const view = renderWithQueryClient(<Harness />);
    expect(await view.findByRole("combobox", { name: /^Answer style/ })).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Who answers/ })).toBeNull();
    expect(view.queryByRole("button", { name: /^Permissions/ })).toBeNull();
    expect(view.getByTestId("cmds").textContent).toBe("none");
    expect(view.container.textContent ?? "").not.toMatch(/code|agent|coder|task/i);
  });

  describe("on a phone (PH3): one rounded box", () => {
    const realMatchMedia = window.matchMedia;
    beforeEach(() => { window.matchMedia = ((query: string) => ({ matches: query.includes("max-width: 639"), media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false, onchange: null })) as unknown as typeof window.matchMedia; });
    afterEach(() => { window.matchMedia = realMatchMedia; });

    test("N6: coding on with no session yet (the New screen): the picker chip is visible in the box so the worker and mode can be chosen; no reply-language chip or globe", async () => {
      serve(true);
      const view = renderWithQueryClient(<Harness />);
      const trigger = await view.findByRole("button", { name: "Who answers: Local Standard" });
      expect(trigger.closest(".sr-only")).toBeNull();
      expect(view.queryByRole("button", { name: /translate|reply language/i })).toBeNull();
    });

    test("with a coding session open the box carries no visible picker label: the picker stays mounted out of sight for the meta row and slash commands", async () => {
      setChatWorkspace("s1", "c1");
      serve(true);
      const view = renderWithQueryClient(<Harness />);
      const trigger = await view.findByRole("button", { name: "Who answers: Local Standard" });
      // Only the trigger is hidden (the wrapper's variant), never the menu: a clipped wrapper cut the phone sheet away.
      expect(trigger.closest('[class*="model-selector-trigger"][class*=":sr-only"]')).toBeTruthy();
      setChatWorkspace(null);
    });

    test("a person with coding off gets no worker chip on a phone", async () => {
      serve(false);
      const view = renderWithQueryClient(<Harness />);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(view.queryByRole("button", { name: /who answers/i })).toBeNull();
    });

    test("a wide screen keeps the visible label", async () => {
      window.matchMedia = realMatchMedia;
      serve(true);
      const view = renderWithQueryClient(<Harness />);
      const trigger = await view.findByRole("button", { name: "Who answers: Local Standard" });
      expect(trigger.closest(".sr-only")).toBeNull();
    });
  });
});
