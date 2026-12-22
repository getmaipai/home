import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { useMemo } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { ChatThread } from "@/apps/chat/ChatThread";
import { ChatAgeBandContext } from "@/apps/chat/chatThreadContexts";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { codeApi } from "@/apps/code/codeApi";

const NOOP: ChatModelAdapter = { run: async function* () {} };
const originalCompact = codeApi.compact;
function Harness({ ageBand }: { ageBand: "adult" | "child" | "teen" }) {
  const runtime = useLocalRuntime(NOOP, { initialMessages: [] });
  const client = useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }), []);
  return <QueryClientProvider client={client}><AssistantRuntimeProvider runtime={runtime}><ChatAgeBandContext.Provider value={ageBand}><ChatThread /></ChatAgeBandContext.Provider></AssistantRuntimeProvider></QueryClientProvider>;
}

afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); codeApi.compact = originalCompact; });

test("attached adult workspace lists three commands and compact calls once", async () => {
  const compact = mock(async () => ({ message: "Thread compacted" }));
  codeApi.compact = compact as unknown as typeof codeApi.compact;
  act(() => setChatWorkspace("session-test"));
  const view = render(<MemoryRouter><ToastProvider><Harness ageBand="adult" /></ToastProvider></MemoryRouter>);
  const input = await view.findByRole("textbox");
  fireEvent.change(input, { target: { value: "/" } });
  expect(await view.findByText("/compact")).toBeTruthy();
  expect(view.getByText("/todo")).toBeTruthy();
  expect(view.getByText("/status")).toBeTruthy();
  fireEvent.click(view.getByText("/compact"));
  await waitFor(() => expect(compact).toHaveBeenCalledTimes(1));
});

test("plain, child, and teen chats do not show workspace commands", async () => {
  for (const [ageBand, sessionId] of [["adult", null], ["child", "session-test"], ["teen", "session-test"]] as const) {
    act(() => setChatWorkspace(sessionId));
    const view = render(<MemoryRouter><ToastProvider><Harness ageBand={ageBand} /></ToastProvider></MemoryRouter>);
    fireEvent.change(await view.findByRole("textbox"), { target: { value: "/" } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(view.queryByText("/compact")).toBeNull();
    view.unmount();
  }
});
