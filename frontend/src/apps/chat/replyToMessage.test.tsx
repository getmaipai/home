import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { replyExcerpt } from "@/apps/chat/replyToMessage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { FakeAudioContext } from "../../../tests/fakeAudioContext";

const NOOP: ChatModelAdapter = { run: async function* () { /* messages are seeded */ } };
const done = { type: "complete", reason: "stop" } as const;
const MESSAGES: ThreadMessageLike[] = [
  { role: "user", content: [{ type: "text", text: "What is for dinner?" }] },
  { role: "assistant", content: [{ type: "text", text: "## Tacos\n\n- with **lime**\n- and rice\n- and beans" }], status: done },
];
function Harness() {
  const runtime = useLocalRuntime(NOOP, { initialMessages: MESSAGES });
  return <AssistantRuntimeProvider runtime={runtime}><ChatThread /></AssistantRuntimeProvider>;
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  globalThis.fetch = mock(() => Promise.resolve(Response.json({}))) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("one-tap Reply", () => {
  test("the quote is the opening lines, without markdown marks, cut short", () => {
    expect(replyExcerpt("## Tacos\n\n- with **lime**\n- and rice\n- and beans")).toBe("Tacos\nwith lime…");
    expect(replyExcerpt("Short.")).toBe("Short.");
    expect(replyExcerpt("x".repeat(500))).toBe(`${"x".repeat(160)}…`);
    expect(replyExcerpt("  \n ")).toBe("");
  });

  test("Reply on a reply quotes it in the composer and focuses the box", async () => {
    const view = renderWithQueryClient(<MemoryRouter><Harness /></MemoryRouter>);
    const button = await waitFor(() => {
      const found = view.container.querySelector<HTMLButtonElement>('[data-slot="message-reply"]');
      expect(found).not.toBeNull();
      return found!;
    });
    fireEvent.click(button);
    await waitFor(() => expect(view.container.querySelector('[data-slot="composer-quote"]')?.textContent).toContain("Tacos"));
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
  });
});
