import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { ChatHeaderDataProvider, useSetChatHeaderData, type ChatHeaderData } from "@/apps/chat/chatHeaderData";
import { codeApi } from "@/apps/code/codeApi";

const createForConversation = mock(async (_id: string, _input: Parameters<typeof codeApi.createForConversation>[1]) => ({ coding_session_id: "csess-abc123" }));
const realCreate = codeApi.createForConversation;
const readinessReady = { ready: true, reason: "ready", line: null, can_fix: true };
let ready = true;
let releaseReadiness: (() => void) | null = null;
let holdReadiness = false;

beforeEach(() => {
  ready = true; holdReadiness = false; releaseReadiness = null;
  codeApi.createForConversation = createForConversation;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/code/readiness") && holdReadiness) return new Promise<Response>((resolve) => { releaseReadiness = () => resolve(Response.json(readinessReady)); });
    if (url.endsWith("/api/code/readiness")) return Promise.resolve(Response.json(ready ? readinessReady : { ...readinessReady, ready: false, reason: "not_ready", line: "Code is not ready." }));
    if (url.endsWith("/api/code/sessions/tiers")) return Promise.resolve(Response.json({ tiers: ["standard"], last: "standard" }));
    if (url.endsWith("/api/code/environments")) return Promise.resolve(Response.json({ environments: [], default_id: "hub" }));
    if (url.endsWith("/api/code/git-connections")) return Promise.resolve(Response.json({ connections: [] }));
    return Promise.resolve(Response.json([]));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); codeApi.createForConversation = realCreate; createForConversation.mockClear(); });

function Publisher({ data }: { data: ChatHeaderData }) { useSetChatHeaderData(data); return null; }
function headerData(overrides: Partial<ChatHeaderData> = {}): ChatHeaderData {
  return { title: "Chat", ttsAvailable: false, autoReadReplies: false, onAutoReadRepliesChange: () => {}, onRename: async () => {}, onDelete: async () => {}, pinnable: true, pinned: false, onPinChange: async () => {}, onArchive: async () => {}, companionId: null, companions: [], onCompanionChange: async () => {}, conversationExists: true, person: { id: "p1", role: "adult", age_band: "adult" } as never, conversationId: "conv-1", codingSessionId: null, codingSessions: [], onWorkspaceChange: async () => {}, ...overrides } as ChatHeaderData;
}
async function setup(overrides: Partial<ChatHeaderData> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><TooltipProvider><MemoryRouter><ChatHeaderDataProvider><Publisher data={headerData(overrides)} /><ChatHeaderBar /></ChatHeaderDataProvider></MemoryRouter></TooltipProvider></QueryClientProvider>);
  const body = within(document.body);
  const trigger = await view.findByRole("button", { name: "Conversation actions" });
  await act(async () => { fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(trigger); });
  return { view, body };
}

describe("create workspace from chat", () => {
  test("opens Code new session form and submits once with this conversation and form values", async () => {
    const { body } = await setup();
    fireEvent.click(await body.findByText("Start a workspace"));
    expect(await body.findByText("What should we build?")).toBeVisible();
    const composer = document.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      fireEvent.change(composer, { target: { value: "Build the garden monitor" } });
      fireEvent.keyDown(composer, { key: "Enter" });
    });
    await waitFor(() => expect(createForConversation).toHaveBeenCalledTimes(1));
    expect(createForConversation).toHaveBeenCalledWith("conv-1", expect.objectContaining({ title: "Build the garden monitor", tier: "standard", mode: "ask", firstTask: "Build the garden monitor" }));
  });
  test.each([
    ["child", { person: { id: "p1", role: "child", age_band: "child" } as never }],
    ["teen", { person: { id: "p1", role: "teen", age_band: "teen" } as never }],
    ["shared conversation", { person: { id: "p1", role: "adult", age_band: "adult" } as never, conversationExists: false }],
  ] as const)("does not show for %s", async (_label, overrides) => {
    const { view } = await setup(overrides);
    await waitFor(() => expect(view.queryByText("Start a workspace")).toBeNull());
  });
  test("does not show when Coding is not ready", async () => {
    ready = false;
    const { view } = await setup();
    await waitFor(() => expect(view.queryByText("Start a workspace")).toBeNull());
  });
  test("is listed but disabled while readiness is still loading, then opens the form", async () => {
    holdReadiness = true;
    const { body } = await setup();
    const item = await body.findByRole("menuitem", { name: "Start a workspace" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    await act(async () => { releaseReadiness?.(); });
    await waitFor(() => expect(body.getByRole("menuitem", { name: "Start a workspace" }).getAttribute("aria-disabled")).toBeNull());
  });
});
