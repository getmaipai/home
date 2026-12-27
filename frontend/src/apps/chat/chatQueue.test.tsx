// CHAT-QUEUE-02: Send now on a queued message, and a queue that survives a reload without ever sending twice.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { AssistantRuntimeProvider, ThreadPrimitive, useAui, useLocalRuntime, useRemoteThreadListRuntime, type ChatModelAdapter, type RemoteThreadListAdapter } from "@assistant-ui/react";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter } from "react-router-dom";
import { ChatMessageQueue } from "@/apps/chat/chatThreadSlots";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { __reloadQueueStoreForTest, noteHistoryLoaded, noteRunningTurn } from "@/apps/chat/chatQueueStore";
import type { Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const realFetch = globalThis.fetch;
let sent: string[] = [];
let cancelled: string[] = [];
let finish: (error?: Error) => void = () => {};
let aui: ReturnType<typeof useAui>;

const adapter: ChatModelAdapter = {
  async *run({ messages }) {
    const last = messages.at(-1)!;
    sent.push(last.content.map((part) => (part.type === "text" ? part.text : "")).join(""));
    noteRunningTurn("conv-1", `turn-${sent.length}`);
    await new Promise<void>((resolve, reject) => { finish = (error) => (error ? reject(error) : resolve()); });
    yield { content: [{ type: "text", text: "done" }] };
  },
};
const list: RemoteThreadListAdapter = {
  list: async () => ({ threads: [{ remoteId: "conv-1", status: "regular" }] }),
  fetch: async () => ({ remoteId: "conv-1", status: "regular" }),
  initialize: async () => ({ remoteId: "conv-1", externalId: undefined }),
  rename: async () => {}, archive: async () => {}, unarchive: async () => {}, delete: async () => {},
  generateTitle: async () => new ReadableStream() as never,
};
const history = { load: async () => { noteHistoryLoaded("conv-1"); return { messages: [] }; }, append: async () => {} };

function Grab() {
  const value = useAui();
  useEffect(() => { aui = value; }, [value]);
  return null;
}
function useChatTestRuntime() {
  return useLocalRuntime(adapter, { adapters: { history }, unstable_enableMessageQueue: true, unstable_queueClearOnCancel: false });
}
function Harness() {
  const runtime = useRemoteThreadListRuntime({
    adapter: list,
    initialThreadId: "conv-1",
    runtimeHook: useChatTestRuntime,
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <MemoryRouter>
        <WakeWordPersonContext.Provider value={{ id: "sage", role: "owner" } as Roster}>
          <Grab />
          <ThreadPrimitive.Root><ChatMessageQueue /></ThreadPrimitive.Root>
        </WakeWordPersonContext.Provider>
      </MemoryRouter>
    </AssistantRuntimeProvider>
  );
}
const send = async (text: string) => { await act(async () => { aui.thread().append({ role: "user", content: [{ type: "text", text }] }); await Promise.resolve(); }); };
const open = async () => {
  const view = renderWithQueryClient(<Harness />);
  await waitFor(() => expect(aui?.threadListItem().getState().remoteId).toBe("conv-1"));
  return view;
};

beforeEach(() => {
  sent = []; cancelled = []; finish = () => {}; aui = undefined as never;
  sessionStorage.clear();
  __reloadQueueStoreForTest();
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    const stopped = /\/api\/turn\/([^/]+)\/cancel$/.exec(path);
    if (stopped) { cancelled.push(stopped[1]!); finish(new DOMException("The run was stopped.", "AbortError")); }
    return Promise.resolve(Response.json(stopped ? { cancelled: true } : []));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; sessionStorage.clear(); __reloadQueueStoreForTest(null); });

describe("plain chat queue", () => {
  test("Send now stops the running reply and sends that message ahead of the others", async () => {
    const view = await open();
    await send("first");
    await waitFor(() => expect(sent).toEqual(["first"]));
    await send("second");
    await send("third");
    const buttons = await waitFor(() => { const all = view.getAllByRole("button", { name: /^send now$/i }); expect(all).toHaveLength(2); return all; });
    fireEvent.click(buttons[1]!);
    await waitFor(() => expect(sent).toEqual(["first", "third"]));
    expect(cancelled).toEqual(["turn-1"]);
    await act(async () => { finish(); });
    await waitFor(() => expect(sent).toEqual(["first", "third", "second"]));
  });

  test("waiting messages come back after a reload and are sent once, in order", async () => {
    await open();
    await send("first");
    await waitFor(() => expect(sent).toEqual(["first"]));
    await send("second");
    await send("third");
    await waitFor(() => expect(sessionStorage.getItem("maipai.chat.queued.conv-1")).toContain("third"));

    cleanup(); __reloadQueueStoreForTest(); sent = []; aui = undefined as never;
    await open();
    await waitFor(() => expect(sent).toEqual(["second"]));
    await act(async () => { finish(); });
    await waitFor(() => expect(sent).toEqual(["second", "third"]));
    await act(async () => { finish(); });
    expect(sessionStorage.getItem("maipai.chat.queued.conv-1")).toBeNull();

    cleanup(); __reloadQueueStoreForTest(); sent = []; aui = undefined as never;
    await open();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(sent).toEqual([]);
  });

  test("a tab that was not reloaded (a duplicated tab) sends nothing", async () => {
    sessionStorage.setItem("maipai.chat.queued.conv-1", JSON.stringify({ person: "sage", items: [{ page: "other", id: "a", text: "second" }] }));
    __reloadQueueStoreForTest(false);
    await open();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(sent).toEqual([]);
  });

  test("another person's waiting messages are never sent", async () => {
    sessionStorage.setItem("maipai.chat.queued.conv-1", JSON.stringify({ person: "nova", items: [{ page: "other", id: "a", text: "second" }] }));
    await open();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(sent).toEqual([]);
  });
});
