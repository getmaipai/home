import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { MemoryRouter } from "react-router-dom";
import { ChatThread } from "@/apps/chat/ChatThread";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

afterEach(cleanup);

const ask = (text: string, custom: Record<string, unknown> = {}): ThreadMessageLike => ({ role: "assistant", content: [{ type: "text", text }], status: { type: "complete", reason: "stop" }, metadata: { custom: { turnId: `turn-${text.length}`, conversationId: "conversation-1", ...custom } } });
const user = (text: string): ThreadMessageLike => ({ role: "user", content: [{ type: "text", text }] });

function mount(messages: ThreadMessageLike[]) {
  const sent: string[] = [];
  const run = mock(async function* ({ messages: thread }: { messages: readonly { role: string; content: readonly { type: string; text?: string }[] }[] }) {
    const last = thread.at(-1);
    sent.push(last?.content.map((part) => part.text ?? "").join("") ?? "");
    yield { content: [{ type: "text" as const, text: "Okay." }] };
  });
  const Harness = () => {
    const runtime = useLocalRuntime({ run } as unknown as ChatModelAdapter, { initialMessages: messages });
    return <MemoryRouter><AssistantRuntimeProvider runtime={runtime}><ChatThread /></AssistantRuntimeProvider></MemoryRouter>;
  };
  return { view: renderWithQueryClient(<Harness />), sent };
}

test("a last reply that asks to add something shows Yes and Cancel, and Yes sends one normal user message then the chips go", async () => {
  const { view, sent } = mount([user("Milk please"), ask("Do you want me to add that to your list?")]);
  const yes = await view.findByRole("button", { name: "Yes" });
  expect(view.getByRole("button", { name: "Cancel" })).toBeTruthy();
  fireEvent.click(yes);
  await waitFor(() => expect(sent).toEqual(["Yes"]));
  await waitFor(() => expect(view.queryByRole("button", { name: "Yes" })).toBeNull());
  expect(view.queryByRole("button", { name: "Cancel" })).toBeNull();
});

test("Cancel sends the plain 'No, cancel' reply", async () => {
  const { view, sent } = mount([user("Milk please"), ask("Do you want me to add that to your list?")]);
  fireEvent.click(await view.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(sent).toEqual(["No, cancel"]));
});

test("only the last reply shows chips; an older question shows none", async () => {
  const { view } = mount([user("a"), ask("Should I send it now?"), user("yes"), ask("Sent. Anything else I can do for you today.")]);
  await view.findByText("Sent. Anything else I can do for you today.");
  expect(view.queryByRole("button", { name: "Yes" })).toBeNull();
});

test("no chips on a flagged reply or for a plain question that is not a confirmation", async () => {
  const flagged = mount([user("a"), ask("I cannot help with that. Do you want me to try something else?", { safetyFlagged: true })]);
  await flagged.view.findByText(/I cannot help with that/);
  expect(flagged.view.queryByRole("button", { name: "Yes" })).toBeNull();
  cleanup();
  const plain = mount([user("a"), ask("What time works for you?")]);
  await plain.view.findByText("What time works for you?");
  expect(plain.view.queryByRole("button", { name: "Yes" })).toBeNull();
});
