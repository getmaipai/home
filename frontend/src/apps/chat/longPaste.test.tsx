import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { splitPastes, withPastes } from "@/apps/chat/longPaste";
import { rowsToBranchableMessages } from "@/apps/chat/chatHistoryAdapter";
import { isLongPaste, pastedTextAttachment } from "@maipai/ui/src/elements/attachment.aui";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { FakeAudioContext } from "../../../tests/fakeAudioContext";

const LONG = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
const NOOP: ChatModelAdapter = { run: async function* () {} };
function Harness() {
  const runtime = useLocalRuntime(NOOP);
  return <AssistantRuntimeProvider runtime={runtime}><ChatThread /></AssistantRuntimeProvider>;
}
const realFetch = globalThis.fetch;
beforeEach(() => {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  globalThis.fetch = mock(() => Promise.resolve(Response.json({}))) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("long paste", () => {
  test("long is by lines or by length", () => {
    expect(isLongPaste(LONG)).toBe(true);
    expect(isLongPaste("x".repeat(2000))).toBe(true);
    expect(isLongPaste("one\ntwo\n")).toBe(false);
  });

  test("what is sent reads back as the same words and card", () => {
    const sent = withPastes("look at this", [pastedTextAttachment(LONG)]);
    const back = splitPastes(sent, "m1");
    expect(back.text).toBe("look at this");
    expect(back.attachments.map((a) => a.id)).toEqual(["paste-m1-0"]);
    expect(withPastes(back.text, back.attachments)).toBe(sent);
  });

  test("a reloaded chat draws the card on the person's message, not the tagged words", () => {
    const row = { id: "t1", userText: withPastes("look", [pastedTextAttachment(LONG)]), replyText: "ok", createdAt: "2027-01-02T00:00:00Z" };
    const [turn] = rowsToBranchableMessages([row as never], "Sage", "c1");
    expect(turn!.user.message.content).toBe("look");
    expect(turn!.user.message.attachments).toHaveLength(1);
  });

  test("a reloaded quoted reply keeps the quote apart from the words, with no leading marks", () => {
    const row = { id: "t2", userText: "> Look for 44 decibels.\n> Third rack.\n\nwhich one?", replyText: "ok", createdAt: "2027-01-02T00:00:00Z" };
    const [turn] = rowsToBranchableMessages([row as never], "Sage", "c1");
    expect(turn!.user.message.content).toBe("which one?");
    expect(turn!.user.message.metadata?.custom?.quote).toEqual({ text: "Look for 44 decibels.\nThird rack.", messageId: "" });
  });

  test("pasting a long text into the composer makes a card and leaves the box empty", async () => {
    const view = renderWithQueryClient(<MemoryRouter><Harness /></MemoryRouter>);
    const box = await waitFor(() => {
      const found = view.container.querySelector<HTMLTextAreaElement>("textarea.aui-composer-input");
      expect(found).not.toBeNull();
      return found!;
    });
    fireEvent.paste(box, { clipboardData: { files: [], getData: () => LONG } });
    await waitFor(() => expect(view.container.querySelector('[data-slot="pasted-text-card"]')?.textContent).toContain("30 lines"));
    expect(box.value).toBe("");
    fireEvent.click(view.container.querySelector<HTMLElement>(".aui-attachment-tile-remove")!);
    await waitFor(() => expect(view.container.querySelector('[data-slot="pasted-text-card"]')).toBeNull());
  });
});
