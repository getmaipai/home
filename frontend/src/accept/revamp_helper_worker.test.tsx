import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ChatAgeBandContext, ThinkingModeCapabilityContext, ThinkingModeContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { ComposerSlot } from "@/shell/composer/ComposerSlot";
import { resetPickStore, setPick } from "@/shell/composer/composerPick";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import type { Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

// A helper session is not a worker the picker lists: its composer still names its own worker, never the remembered pick.
const NOOP: ChatModelAdapter = { async *run() { yield { content: [] }; } };
const realFetch = globalThis.fetch;
const person = { id: "p-helper", role: "adult" } as unknown as Roster;

function Harness() {
  const runtime = useLocalRuntime(NOOP, { initialMessages: [] });
  return (
    <MemoryRouter>
      <AssistantRuntimeProvider runtime={runtime}>
        <WakeWordPersonContext.Provider value={person}>
          <ChatAgeBandContext.Provider value="adult">
            <ThinkingModeContext.Provider value={{ mode: "instant", setMode: () => {} }}>
              <ThinkingModeCapabilityContext.Provider value="switchable"><ComposerSlot /></ThinkingModeCapabilityContext.Provider>
            </ThinkingModeContext.Provider>
          </ChatAgeBandContext.Provider>
        </WakeWordPersonContext.Provider>
      </AssistantRuntimeProvider>
    </MemoryRouter>
  );
}
const serve = (opts: { allowed: boolean; codingMessages: number }) => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("coding-access")) return Promise.resolve(Response.json({ allowed: opts.allowed, can_create: opts.allowed }));
    if (url.includes("/messages/page")) return Promise.resolve(Response.json({ messages: Array.from({ length: opts.codingMessages }, (_, i) => ({ id: `m${i}`, seq: i, role: i % 2 ? "assistant" : "user", parts: [], created_at: "2026-12-25T00:00:00Z" })), has_more: false }));
    if (url.endsWith("/api/code/sessions/csess-lock")) return Promise.resolve(Response.json({ session: { id: "csess-lock", agent_kind: "claude_helper" } }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
};
const picker = (view: ReturnType<typeof renderWithQueryClient>) => view.findByRole("button", { name: /^Who answers/ });

beforeEach(() => { resetPickStore(); localStorage.clear(); setChatWorkspace("csess-lock", "conv-lock"); });
afterEach(() => { cleanup(); setChatWorkspace(null); globalThis.fetch = realFetch; });

describe("a helper session's composer", () => {
  test("names the helper, not the remembered Local coder pick", async () => {
    serve({ allowed: true, codingMessages: 2 });
    const view = renderWithQueryClient(<Harness />);
    act(() => setPick({ choice: { kind: "code", agent: "local", model: "standard", effort: "medium" } }));
    await waitFor(async () => expect((await picker(view)).getAttribute("aria-label")).toBe("Who answers: Claude Code helper"));
    expect(view.container.textContent).not.toContain("Local coder");
  });
});
