import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";

const calls: { url: string; method: string; body: string }[] = [];
let childrenStatus = 200;
const realFetch = globalThis.fetch;
beforeEach(() => {
  calls.length = 0; childrenStatus = 200;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: String(init?.body ?? "") });
    const status = String(url).endsWith("/children") ? childrenStatus : 200;
    return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: "nope" }), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

function Bridge({ data }: { data: ChatHeaderData }) { useSetChatHeaderData(data); return null; }
function data(over: Partial<ChatHeaderData> = {}): ChatHeaderData {
  return { title: "Fix build", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: false, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: null, companions: [], onCompanionChange: async () => {}, conversationExists: true, codingSessionId: "s1", ...over };
}
function renderBar(d: ChatHeaderData) {
  return render(<QueryClientProvider client={new QueryClient()}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Bridge data={d} /><ChatHeaderBar /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
}
async function openMenu(view: ReturnType<typeof renderBar>) {
  const trigger = await view.findByRole("button", { name: "Conversation actions" });
  act(() => { fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(trigger); });
}

describe("coding session header menu", () => {
  test("End session stops the session after a confirm", async () => {
    const view = renderBar(data());
    await openMenu(view);
    fireEvent.click(await view.findByRole("menuitem", { name: "End session" }));
    fireEvent.click(await view.findByRole("button", { name: "End session" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/code/sessions/s1/stop" && c.method === "POST")).toBe(true));
  });

  test("Delete session deletes the coding session and keeps the conversation delete for plain chats", async () => {
    let detached = 0;
    const view = renderBar(data({ onWorkspaceChange: async () => { detached += 1; } }));
    await openMenu(view);
    expect(view.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    fireEvent.click(await view.findByRole("menuitem", { name: "Delete session" }));
    expect(await view.findByTestId("destructive-confirm")).toBeTruthy();
    fireEvent.click(await view.findByRole("button", { name: "Delete session" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/code/sessions/s1" && c.method === "DELETE")).toBe(true));
    await waitFor(() => expect(detached).toBe(1));
    cleanup();
    const plain = renderBar(data({ codingSessionId: null }));
    await openMenu(plain);
    expect(await plain.findByRole("menuitem", { name: "Delete" })).toBeTruthy();
    expect(plain.queryByRole("menuitem", { name: "End session" })).toBeNull();
  });

  test("a Helper menu choice opens a confirm that starts a real helper", async () => {
    const view = renderBar(data());
    act(() => { window.dispatchEvent(new CustomEvent("maipai:start-helper", { detail: { sessionId: "s1", kind: "codex" } })); });
    const input = await view.findByRole("textbox", { name: "What should the helper do?" });
    fireEvent.change(input, { target: { value: "Write the tests" } });
    fireEvent.click(await view.findByRole("button", { name: "Start helper" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/code/sessions/s1/children" && c.body === JSON.stringify({ worker: "codex", brief: "Write the tests" }))).toBe(true));
  });

  test("an older hub that has no helper route says so", async () => {
    childrenStatus = 404;
    const view = renderBar(data());
    act(() => { window.dispatchEvent(new CustomEvent("maipai:start-helper", { detail: { sessionId: "s1", kind: "local" } })); });
    fireEvent.change(await view.findByRole("textbox", { name: "What should the helper do?" }), { target: { value: "x" } });
    fireEvent.click(await view.findByRole("button", { name: "Start helper" }));
    expect((await view.findAllByText(/cannot start helpers yet/))[0]).toBeTruthy();
  });
});
