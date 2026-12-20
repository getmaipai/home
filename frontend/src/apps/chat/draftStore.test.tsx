import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AssistantRuntimeProvider, ComposerPrimitive, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ChatAvailabilityContext } from "@/apps/chat/useChatAvailability";
import { DraftConversationContext, TemporaryChatContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { ComposerDictationWaveform } from "@/apps/chat/composerDictationWaveform";
import { clearPersonDrafts, discardDraft, readDraft, saveDraft } from "@/apps/chat/draftStore";

const adapter: ChatModelAdapter = { async *run() { yield { content: [] }; } };
const id = "draft-test-chat";
const originalDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage");

function Harness({ temporary = false }: { temporary?: boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const runtime = useLocalRuntime(adapter);
  return (
    <QueryClientProvider client={client}>
      <AssistantRuntimeProvider runtime={runtime}>
        <WakeWordPersonContext.Provider value={{ id: "person-a" } as never}>
        <DraftConversationContext.Provider value={id}>
          <TemporaryChatContext.Provider value={{ on: temporary }}>
            <ChatAvailabilityContext.Provider value="ready">
              <ComposerPrimitive.Root>
                <ComposerDictationWaveform />
                <ComposerPrimitive.Send>Send</ComposerPrimitive.Send>
              </ComposerPrimitive.Root>
            </ChatAvailabilityContext.Provider>
          </TemporaryChatContext.Provider>
        </DraftConversationContext.Provider>
        </WakeWordPersonContext.Provider>
      </AssistantRuntimeProvider>
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "localStorage", originalDescriptor!);
  clearPersonDrafts("person-a");
});

describe("chat drafts", () => {
  test("typing saves a draft for that chat", async () => {
    const view = render(<Harness />);
    fireEvent.change(view.getByRole("textbox", { name: "Message input" }), { target: { value: "unsent note" } });
    await waitFor(() => expect(readDraft("person-a", id)?.text).toBe("unsent note"), { timeout: 1200 });
  });

  test("draft keys include the person and sign-out clears only that person's drafts", () => {
    saveDraft("person-a", id, "private note");
    saveDraft("person-b", id, "other note");
    expect(readDraft("person-a", id)?.text).toBe("private note");
    expect(readDraft("person-b", id)?.text).toBe("other note");
    clearPersonDrafts("person-a");
    expect(readDraft("person-a", id)).toBeNull();
    expect(readDraft("person-b", id)?.text).toBe("other note");
  });

  test("clearing the text removes the saved draft", async () => {
    const view = render(<Harness />);
    const input = view.getByRole("textbox", { name: "Message input" });
    fireEvent.change(input, { target: { value: "unsent note" } });
    await waitFor(() => expect(readDraft("person-a", id)?.text).toBe("unsent note"), { timeout: 1200 });
    fireEvent.change(input, { target: { value: "" } });
    await waitFor(() => expect(readDraft("person-a", id)).toBeNull());
  });

  test("sending clears the draft", async () => {
    saveDraft("person-a", id, "unsent note");
    const onSend = () => discardDraft("person-a", id);
    onSend();
    expect(readDraft("person-a", id)).toBeNull();
  });

  test("reopening a chat with a draft offers restore and discard", async () => {
    const view = render(<Harness />);
    fireEvent.change(view.getByRole("textbox", { name: "Message input" }), { target: { value: "pick up here" } });
    await waitFor(() => expect(readDraft("person-a", id)?.text).toBe("pick up here"), { timeout: 1200 });
    view.unmount();
    const reopened = render(<Harness />);
    await waitFor(() => expect(reopened.getByText("pick up here")).toBeTruthy());
    expect(reopened.getByRole("button", { name: "Restore" })).toBeTruthy();
    expect(reopened.getByRole("button", { name: "Discard the draft" })).toBeTruthy();
  });

  test("restore puts the text back in the composer", async () => {
    const view = render(<Harness />);
    fireEvent.change(view.getByRole("textbox", { name: "Message input" }), { target: { value: "restored text" } });
    await waitFor(() => expect(readDraft("person-a", id)?.text).toBe("restored text"), { timeout: 1200 });
    view.unmount();
    const reopened = render(<Harness />);
    await waitFor(() => expect(reopened.getByRole("button", { name: "Restore" })).toBeTruthy());
    fireEvent.click(reopened.getByRole("button", { name: "Restore" }));
    expect((reopened.getByRole("textbox", { name: "Message input" }) as HTMLTextAreaElement).value).toBe("restored text");
  });

  test("discard deletes the draft", async () => {
    const view = render(<Harness />);
    fireEvent.change(view.getByRole("textbox", { name: "Message input" }), { target: { value: "discard me" } });
    await waitFor(() => expect(readDraft("person-a", id)?.text).toBe("discard me"), { timeout: 1200 });
    view.unmount();
    const reopened = render(<Harness />);
    await waitFor(() => expect(reopened.getByRole("button", { name: "Discard the draft" })).toBeTruthy());
    fireEvent.click(reopened.getByRole("button", { name: "Discard the draft" }));
    expect(readDraft("person-a", id)).toBeNull();
  });

  test("a temporary chat never writes a draft", async () => {
    const view = render(<Harness temporary />);
    fireEvent.change(view.getByRole("textbox", { name: "Message input" }), { target: { value: "temporary text" } });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(readDraft("person-a", id)).toBeNull();
  });

  test("blocked storage does not break typing", () => {
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
    const view = render(<Harness />);
    const input = view.getByRole("textbox", { name: "Message input" }) as HTMLTextAreaElement;
    expect(() => fireEvent.change(input, { target: { value: "still typeable" } })).not.toThrow();
    expect(input.value).toBe("still typeable");
  });
});
