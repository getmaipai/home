import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { MemoryRouter } from "react-router-dom";
import { ChatThread } from "@/apps/chat/ChatThread";
import { ChatAgeBandContext } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

afterEach(() => cleanup());

function Fixture({ prompt, band = "adult", tool, stream = false, viewerIsOwner = true }: { prompt: string; band?: "child" | "teen" | "adult"; tool?: string; stream?: boolean; viewerIsOwner?: boolean }) {
  const assistantContent: ThreadMessageLike["content"] = stream ? [{ type: "text", text: "A streamed answer" }] : tool ? [{ type: "tool-call", toolCallId: "pending-tool", toolName: tool, args: {} }] : [];
  const adapter: ChatModelAdapter = { run: async function* () {} };
  const runtime = useLocalRuntime(adapter, { initialMessages: [{ role: "user", content: [{ type: "text", text: prompt }] }, { role: "assistant", content: assistantContent, status: { type: "running" } }] });
  return <AssistantRuntimeProvider runtime={runtime}><MemoryRouter><ChatAgeBandContext.Provider value={band}><ChatThread viewerIsOwner={viewerIsOwner} /></ChatAgeBandContext.Provider></MemoryRouter></AssistantRuntimeProvider>;
}

async function send(prompt: string, options: { band?: "child" | "teen" | "adult"; tool?: string; stream?: boolean; viewerIsOwner?: boolean } = {}) {
  const view = renderWithQueryClient(<Fixture prompt={prompt} {...options} />);
  if (!options.stream) await waitFor(() => expect(view.container.querySelector('[data-slot="typing-indicator"], [data-slot="running-line"]')).not.toBeNull());
  return view;
}
function icon(view: ReturnType<typeof renderWithQueryClient>) { return view.container.querySelector('[data-slot="typing-indicator-icon"]')?.getAttribute("data-icon") ?? null; }

describe("chat thinking icon", () => {
  test("waiting on a card question shows payment", async () => { const v = await send("my card was declined"); await waitFor(() => expect(icon(v)).toBe("payment")); });
  test("a running weather tool shows weather", async () => { const v = await send("hello", { tool: "weather" }); await waitFor(() => expect(icon(v)).toBe("weather")); });
  test("an unknown topic shows the working line without an icon", async () => { const v = await send("hello"); await waitFor(() => expect(v.container.querySelector('[data-slot="running-line"]')).not.toBeNull()); expect(icon(v)).toBeNull(); });
  test("text streaming removes the bubble", async () => { const v = await send("hello", { stream: true }); await waitFor(() => expect(v.container.textContent).toContain("A streamed answer")); expect(v.container.querySelector('[data-slot="typing-indicator"]')).toBeNull(); });
  test("adults see the elapsed working line and no typing bubble beside it", async () => { const v = await send("hello"); await waitFor(() => expect(v.container.querySelector('[data-slot="running-line"]')).not.toBeNull()); expect(v.container.querySelector('[data-slot="typing-indicator"]')).toBeNull(); });
  test("a child sees dots only for a health topic", async () => { const v = await send("I need a doctor", { band: "child" }); await waitFor(() => expect(v.container.querySelector('[data-slot="typing-indicator"]')).not.toBeNull()); expect(icon(v)).toBeNull(); expect(v.container.querySelector('[data-slot="running-line"]')).toBeNull(); expect(v.container.querySelector('[data-icon="health"]')).toBeNull(); expect(v.container.querySelector('[data-icon="person-standing"]')).toBeNull(); });
  test("a non-owner view shows no topic icon", async () => { const v = await send("my card was declined", { viewerIsOwner: false }); await waitFor(() => expect(v.container.querySelector('[data-slot="running-line"]')).not.toBeNull()); expect(icon(v)).toBeNull(); });
});
