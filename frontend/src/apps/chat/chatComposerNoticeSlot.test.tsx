import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { ChatComposerNoticeContext, type ChatComposerNoticeValue } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

// PREP-21 (owner, 2026-12-30), replacing CHAT-COMPOSER-SLOT-01's line under the box: a wide screen says it directly above the box, in a new
// chat and an existing one; with nothing to say the line takes no room, and the box never moves off the bottom.
const NOOP: ChatModelAdapter = { run: async function* () { /* messages are seeded */ } };
const done = { type: "complete", reason: "stop" } as const;
const MESSAGES: ThreadMessageLike[] = [
  { role: "user", content: [{ type: "text", text: "Hello" }] },
  { role: "assistant", content: [{ type: "text", text: "Hi." }], status: done },
];
const NOTICE: ChatComposerNoticeValue = { text: "Chat is paused.", repairsLink: null };

function Harness({ messages, notice }: { messages: ThreadMessageLike[]; notice: ChatComposerNoticeValue | null }) {
  const runtime = useLocalRuntime(NOOP, { initialMessages: messages });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatComposerNoticeContext.Provider value={notice}><ChatThread /></ChatComposerNoticeContext.Provider>
    </AssistantRuntimeProvider>
  );
}
const realFetch = globalThis.fetch;
beforeEach(() => { globalThis.fetch = mock(() => Promise.resolve(Response.json({}))) as unknown as typeof fetch; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

async function slot(messages: ThreadMessageLike[], notice: ChatComposerNoticeValue | null) {
  const view = renderWithQueryClient(<MemoryRouter><Harness messages={messages} notice={notice} /></MemoryRouter>);
  await waitFor(() => expect(view.container.querySelector('[data-slot="aui_composer-shell"]')).not.toBeNull());
  return { el: view.container.querySelector('[data-slot="aui_composer-notice"]') as HTMLElement | null, box: view.container.querySelector('[data-slot="aui_composer-shell"]')! };
}

describe("composer notice sits above the box", () => {
  for (const [name, messages] of [["new chat", [] as ThreadMessageLike[]], ["existing chat", MESSAGES]] as const) {
    test(`${name}: nothing to say takes no room`, async () => {
      const { el } = await slot(messages, null);
      expect(el?.querySelector("[data-chat-notice]") ?? null).toBeNull();
      expect(el?.className ?? "empty:hidden").toContain("empty:hidden");
    });
    test(`${name}: a notice is whole and above the box`, async () => {
      const { el, box } = await slot(messages, NOTICE);
      await waitFor(() => expect(el!.querySelector("[data-chat-notice-text]")?.textContent).toBe(NOTICE.text));
      expect(el!.getAttribute("data-place")).toBe("above");
      expect(el!.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(el!.className).not.toContain("truncate");
    });
  }
});
