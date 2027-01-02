// I15: a companion handing a job to a coding agent reads as one card (title, project, privacy) with nothing left to send.
import { describe, expect, test } from "bun:test";
import { AssistantRuntimeProvider, ThreadPrimitive, MessagePrimitive, useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import { render, cleanup } from "@testing-library/react";
import { AttachedTurn, CompanionFooter } from "@/apps/code/codeThreadParts";

const companion: ThreadMessageLike = { role: "assistant", id: "c", content: [{ type: "text", text: "I will hand it over now." }], metadata: { custom: { author: "companion:x" } } };
const attached: ThreadMessageLike = { role: "assistant", id: "a", content: [{ type: "tool-call", toolCallId: "a:attached", toolName: "attached", args: {}, result: {} }], metadata: { custom: { author: "system" } } };

function Harness({ messages }: { messages: ThreadMessageLike[] }) {
  const runtime = useExternalStoreRuntime({ messages, convertMessage: (m: ThreadMessageLike) => m, onNew: async () => {} });
  return <AssistantRuntimeProvider runtime={runtime}><ThreadPrimitive.Messages>{() => <MessagePrimitive.Root>
    <MessagePrimitive.Parts components={{ tools: { by_name: { attached: () => <AttachedTurn agent="Local coder" project="Scratch folder" where="Indigo Studio" /> } } }} />
    <CompanionFooter onSend={() => undefined} />
  </MessagePrimitive.Root>}</ThreadPrimitive.Messages></AssistantRuntimeProvider>;
}

describe("I15 handoff card", () => {
  test("title, project line and privacy line are in one card, and no Send button is left", () => {
    const view = render(<Harness messages={[companion, attached]} />);
    const card = view.container.querySelector('[data-slot="code-handoff-card"]');
    expect(card?.textContent).toContain("Handed to Local coder");
    expect(card?.textContent).toContain("Scratch folder");
    expect(card?.textContent).toContain("Indigo Studio");
    expect(card?.querySelector('[data-slot="code-privacy"]')).toBeTruthy();
    expect(view.container.textContent).not.toContain("Send to agent");
    cleanup();
  });
  test("a companion reply with no handoff keeps the button; a plain attach keeps the line", () => {
    const view = render(<Harness messages={[companion]} />);
    expect(view.container.textContent).toContain("Send to agent");
    cleanup();
    const plain = render(<Harness messages={[attached]} />);
    expect(plain.container.querySelector('[data-slot="code-handoff-card"]')).toBeNull();
    expect(plain.container.textContent).toContain("Project attached");
    cleanup();
  });
});
