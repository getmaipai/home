import { afterEach, expect, test } from "bun:test";
import { chatDraftKey } from "@/apps/chat/chatDrafts";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { api } from "@/lib/api";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

const NOOP: ChatModelAdapter = { async run() { return { content: [{ type: "text", text: "Hi" }] }; } };

function Harness() {
  const runtime = useLocalRuntime(NOOP);
  return <AssistantRuntimeProvider runtime={runtime}><ChatThread personId="p1" /></AssistantRuntimeProvider>;
}

afterEach(() => cleanup());

test("a half-written message comes back in the chat screen and sign-out clears it", async () => {
  localStorage.clear();
  const screen = () => renderWithQueryClient(<MemoryRouter><ToastProvider><Harness /></ToastProvider></MemoryRouter>);
  const box = (view: ReturnType<typeof screen>) => view.getByRole("textbox") as HTMLTextAreaElement;
  const first = screen();
  fireEvent.change(box(first), { target: { value: "half a thought" } });
  await waitFor(() => expect(localStorage.getItem(chatDraftKey("p1", "new"))).toBe("half a thought"));
  first.unmount();
  const second = screen();
  await waitFor(() => expect(box(second).value).toBe("half a thought"));
  second.unmount();
  await api.logout().catch(() => undefined);
  expect(localStorage.getItem(chatDraftKey("p1", "new"))).toBeNull();
});
