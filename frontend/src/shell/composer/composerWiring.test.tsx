import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ChatAgeBandContext, ThinkingModeCapabilityContext, ThinkingModeContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { ComposerSlot, useComposerSlashCommands } from "@/shell/composer/ComposerSlot";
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
  test("coding on: the Auto picker, the permission icon and the five slash commands", async () => {
    serve(true);
    const view = renderWithQueryClient(<Harness />);
    expect(await view.findByRole("button", { name: "Who answers: Auto" })).toBeTruthy();
    expect(view.queryAllByRole("button", { name: /^Permissions/ })).toHaveLength(0);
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

    test("coding on: the box carries no visible Auto label, no reply-language chip and no globe; the worker picker stays mounted out of sight so a slash command or the meta row can open it", async () => {
      serve(true);
      const view = renderWithQueryClient(<Harness />);
      const trigger = await view.findByRole("button", { name: "Who answers: Auto" });
      expect(trigger.closest(".sr-only")).toBeTruthy();
      expect(view.queryByRole("button", { name: /translate|reply language/i })).toBeNull();
    });

    test("a wide screen keeps the visible Auto label", async () => {
      window.matchMedia = realMatchMedia;
      serve(true);
      const view = renderWithQueryClient(<Harness />);
      const trigger = await view.findByRole("button", { name: "Who answers: Auto" });
      expect(trigger.closest(".sr-only")).toBeNull();
    });
  });
});
