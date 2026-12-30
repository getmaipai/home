import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cleanup, waitFor } from "@testing-library/react";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { MemoryRouter } from "react-router-dom";
import { ChatThread } from "./ChatThread";
import { ChatAgeBandContext } from "./chatThreadContexts";
import { THREAD_SLOTS } from "./elementBindings";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);
const tokens = readFileSync(new URL("../../shell/tokens.css", import.meta.url), "utf8");

function Working({ band }: { band: "child" | "adult" }) {
  const adapter: ChatModelAdapter = { run: async function* () {} };
  const runtime = useLocalRuntime(adapter, { initialMessages: [{ role: "user", content: [{ type: "text", text: "my card was declined" }] }, { role: "assistant", content: [], status: { type: "running" } }] });
  return <AssistantRuntimeProvider runtime={runtime}><MemoryRouter><ChatAgeBandContext.Provider value={band}><ChatThread viewerIsOwner /></ChatAgeBandContext.Provider></MemoryRouter></AssistantRuntimeProvider>;
}

describe("chat look: the last three gaps", () => {
  test("the person's own bubble is the kit's accent bubble, colored by the look", () => {
    expect(THREAD_SLOTS.userBubble).toBe("accent");
  });

  test("the composer is 42px high with 28px controls, 26px Send and an 8px inset", () => {
    const block = tokens.slice(tokens.indexOf('[data-slot="chat-pane"] {\n  --composer-compact-row-height'));
    const desktop = block.slice(0, block.indexOf("}"));
    expect(desktop).toContain("--composer-compact-row-height: 2.625rem;");
    expect(desktop).toContain("--composer-compact-control-size: 28px;");
    expect(desktop).toContain("--composer-compact-send-size: 26px;");
    expect(desktop).toContain("--composer-compact-inset-start: 8px;");
    expect(desktop).toContain("--composer-compact-inset-end: 8px;");
  });

  test("while the working line shows there are no typing dots, and the line keeps the topic mark", async () => {
    const view = renderWithQueryClient(<Working band="adult" />);
    await waitFor(() => expect(view.container.querySelector('[data-slot="running-line"]')).not.toBeNull());
    expect(view.container.querySelector('[data-slot="typing-indicator"]')).toBeNull();
    await waitFor(() => expect(view.container.querySelector('[data-slot="running-line"] [data-icon="payment"]')).not.toBeNull());
  });

  test("a child, who has no working line, keeps the dots", async () => {
    const view = renderWithQueryClient(<Working band="child" />);
    await waitFor(() => expect(view.container.querySelector('[data-slot="typing-indicator"]')).not.toBeNull());
    expect(view.container.querySelector('[data-slot="running-line"]')).toBeNull();
  });
});
