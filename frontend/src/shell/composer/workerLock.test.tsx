import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ChatAgeBandContext, ThinkingModeCapabilityContext, ThinkingModeContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { ComposerSlot } from "@/shell/composer/ComposerSlot";
import { getPick, resetPickStore, setPick } from "@/shell/composer/composerPick";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import type { Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

// LOCK-01 (decision 26): one main worker per session. The worker is chosen before the first coding turn, fixed after it; model and effort stay changeable.
const NOOP: ChatModelAdapter = { async *run() { yield { content: [] }; } };
const realFetch = globalThis.fetch;
const person = { id: "p-lock", role: "adult" } as unknown as Roster;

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
    if (url.includes("/api/code/workers/")) return Promise.resolve(Response.json({ state: "ready", line: null, models: url.includes("codex") ? [{ id: "gpt-6-luna", name: "GPT-6 Luna" }] : [{ id: "opus-5.5", name: "Opus 5.5" }, { id: "sonnet-5.5", name: "Sonnet 5.5" }], efforts: ["low", "medium", "high"].map((id) => ({ id, name: id })), current: { model: null, effort: null } }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
};
const picker = (view: ReturnType<typeof renderWithQueryClient>) => view.findByRole("button", { name: /^Who answers/ });

beforeEach(() => { resetPickStore(); localStorage.clear(); setChatWorkspace("csess-lock", "conv-lock"); });
afterEach(() => { cleanup(); setChatWorkspace(null); globalThis.fetch = realFetch; });

describe("worker lock", () => {
  test("before the first coding turn the worker is still a choice", async () => {
    serve({ allowed: true, codingMessages: 0 });
    const view = renderWithQueryClient(<Harness />);
    act(() => setPick({ choice: { kind: "code", agent: "claude-code", model: "sonnet-5.5", effort: "high" } }));
    fireEvent.click(await picker(view));
    expect(view.queryByLabelText(/This session stays with/)).toBeNull();
    fireEvent.click(await view.findByRole("menuitem", { name: /^Codex/ }));
    fireEvent.click(view.getByRole("menuitemradio", { name: /GPT-6 Luna/ }));
    expect(getPick().choice).toMatchObject({ agent: "codex" });
  });

  test("after the first coding turn the worker is fixed, model and effort still change", async () => {
    serve({ allowed: true, codingMessages: 2 });
    const view = renderWithQueryClient(<Harness />);
    act(() => setPick({ choice: { kind: "code", agent: "claude-code", model: "sonnet-5.5", effort: "high" } }));
    fireEvent.click(await picker(view));
    await waitFor(() => expect(view.getByLabelText("This session stays with Claude")).toBeTruthy());
    // The locked sheet offers no other worker to pick; the worker stays, its model and effort stay changeable.
    expect(view.queryByText("Codex")).toBeNull();
    expect(getPick().choice).toMatchObject({ agent: "claude-code" });
    fireEvent.click(view.getByRole("menuitem", { name: /^Claude/ }));
    fireEvent.click(view.getByRole("menuitemradio", { name: /Opus 5.5/ }));
    fireEvent.click(view.getByRole("button", { name: /^Who answers/ }));
    fireEvent.click(view.getByRole("menuitem", { name: /^Claude/ }));
    fireEvent.click(view.getByRole("menuitem", { name: /^Effort/ }));
    fireEvent.click(view.getByRole("menuitemradio", { name: /^Low/ }));
    expect(getPick().choice).toEqual({ kind: "code", agent: "claude-code", model: "opus-5.5", effort: "low" });
  });

  test("a locked Codex session still offers its effort and model choices and no other worker", async () => {
    serve({ allowed: true, codingMessages: 2 });
    const view = renderWithQueryClient(<Harness />);
    act(() => setPick({ choice: { kind: "code", agent: "codex", model: "gpt-6-luna", effort: "medium" } }));
    fireEvent.click(await picker(view));
    await waitFor(() => expect(view.getByLabelText("This session stays with Codex")).toBeTruthy());
    expect(view.queryByText("Claude Code")).toBeNull();
    fireEvent.click(view.getByRole("menuitem", { name: /^Codex/ }));
    expect(view.getByRole("menuitemradio", { name: /GPT-6 Luna/ })).toBeTruthy();
    fireEvent.click(view.getByRole("menuitem", { name: /^Effort/ }));
    fireEvent.click(view.getByRole("menuitemradio", { name: /^High/ }));
    expect(getPick().choice).toEqual({ kind: "code", agent: "codex", model: "gpt-6-luna", effort: "high" });
  });

  test("a local coding session locks the same way", async () => {
    serve({ allowed: true, codingMessages: 1 });
    const view = renderWithQueryClient(<Harness />);
    act(() => setPick({ choice: { kind: "code", agent: "local", model: "standard", effort: "medium" } }));
    fireEvent.click(await picker(view));
    await waitFor(() => expect(view.getByLabelText("This session stays with Local")).toBeTruthy());
    const local = view.queryByRole("menuitem", { name: /^Local/ });
    if (local) fireEvent.click(local);
    expect(view.getByRole("menuitemradio", { name: /^Standard/ })).toBeTruthy();
  });

  test("a coding-off person never sees the picker, a lock or a worker", async () => {
    serve({ allowed: false, codingMessages: 3 });
    const view = renderWithQueryClient(<Harness />);
    expect(await view.findByRole("combobox", { name: /^Answer style/ })).toBeTruthy();
    expect(view.queryByRole("button", { name: /^Who answers/ })).toBeNull();
    expect(view.queryByLabelText(/This session stays with/)).toBeNull();
    expect(view.container.textContent ?? "").not.toMatch(/Codex|Claude Code|Local coder/);
  });
});
