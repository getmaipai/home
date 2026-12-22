import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { MemoryRouter } from "react-router-dom";
import { ChatThread } from "@/apps/chat/ChatThread";
import { ConfirmAskAnswerContext } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

afterEach(cleanup);

test("QuickConfirm under the latest pending reply posts one normal yes turn", async () => {
  const run = mock(async function* () {});
  const respond = mock((turnId: string, approved: boolean) => { expect(turnId).toBe("turn-1"); expect(approved).toBe(true); });
  const messages: ThreadMessageLike[] = [{ role: "assistant", content: [{ type: "text", text: "May I continue?" }, { type: "tool-call", toolCallId: "confirm-1", toolName: "quick_confirm", args: {}, result: { package_id: "assistant", open: true, turn_id: "turn-1", prompt: "May I continue?" } }], status: { type: "complete", reason: "stop" }, metadata: { custom: { turnId: "turn-1", conversationId: "conversation-1" } } }];
  const Harness = () => {
    const runtime = useLocalRuntime({ run } as ChatModelAdapter, { initialMessages: messages });
    return <MemoryRouter><AssistantRuntimeProvider runtime={runtime}><ConfirmAskAnswerContext.Provider value={respond}><ChatThread /></ConfirmAskAnswerContext.Provider></AssistantRuntimeProvider></MemoryRouter>;
  };
  const view = renderWithQueryClient(<Harness />);
  fireEvent.click(await view.findByRole("button", { name: "Yes" }));
  expect(respond).toHaveBeenCalledTimes(1);
});
