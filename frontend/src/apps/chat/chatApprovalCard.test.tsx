import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { MemoryRouter } from "react-router-dom";
import { ConfirmAskAnswerContext } from "@/apps/chat/chatThreadContexts";
import { ChatThread } from "@/apps/chat/ChatThread";

afterEach(cleanup);

describe("approval card edits", () => {
  test("shows editable plain values and confirms the changed value", () => {
    const respond = mock(() => undefined);
    const messages: ThreadMessageLike[] = [{ role: "assistant", content: [{ type: "tool-call", toolCallId: "ask", toolName: "confirm", args: {}, result: { package_id: "calendar", open: true, turn_id: "turn-1", fields: [{ key: "note", type: "string", value: "Rent" }] } }], status: { type: "complete", reason: "stop" } }];
    const Harness = () => {
      const runtime = useLocalRuntime({ run: async function* () {} } as ChatModelAdapter, { initialMessages: messages });
      return <MemoryRouter><AssistantRuntimeProvider runtime={runtime}><ConfirmAskAnswerContext.Provider value={respond}><ChatThread /></ConfirmAskAnswerContext.Provider></AssistantRuntimeProvider></MemoryRouter>;
    };
    const view = renderWithQueryClient(<Harness />);
    fireEvent.change(view.getByDisplayValue("Rent"), { target: { value: "March rent" } });
    fireEvent.click(view.getByRole("button", { name: "Allow once" }));
    expect(respond).toHaveBeenCalledWith("turn-1", true, { note: "March rent" });
  });
});
