import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { guidedChipLabel } from "@/apps/chat/guidedSessionChip";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

// HOME-07: the chip above the composer while a guided session is open: "Step 2 of 5: Mix", Pause (Resume while paused) and Stop.
const NOOP: ChatModelAdapter = { run: async function* () { /* messages are seeded */ } };
const MESSAGES: ThreadMessageLike[] = [
  { role: "user", content: [{ type: "text", text: "Walk me through it" }] },
  { role: "assistant", content: [{ type: "text", text: "Sure." }], status: { type: "complete", reason: "stop" } },
];
const session = (over: Record<string, unknown> = {}) => ({ id: "guided-abc", conversation_id: "c1", title: "Bake a cake", total_steps: 5, current_step: 2, current_title: "Mix", state: "running", label: "Step 2 of 5", ...over });

function Harness() {
  const runtime = useLocalRuntime(NOOP, { initialMessages: MESSAGES });
  return <MemoryRouter><AssistantRuntimeProvider runtime={runtime}><ChatThread /></AssistantRuntimeProvider></MemoryRouter>;
}

const realFetch = globalThis.fetch;
let calls: Array<{ url: string; method: string }> = [];
function reply(current: unknown, acted?: (url: string) => unknown) {
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/api/guided-sessions/current")) return Promise.resolve(Response.json(current));
    if (url.includes("/api/guided-sessions/") && acted) return Promise.resolve(Response.json(acted(url)));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
}
beforeEach(() => { calls = []; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe("guidedChipLabel", () => {
  test("names the step number, the total and the step title", () => {
    expect(guidedChipLabel({ current_step: 2, total_steps: 5, current_title: "Mix" })).toBe("Step 2 of 5: Mix");
    expect(guidedChipLabel({ current_step: 1, total_steps: 3, current_title: "" })).toBe("Step 1 of 3");
  });
});

describe("guided session chip", () => {
  test("an empty {} API reply shows no chip and no error", async () => {
    reply({});
    const view = renderWithQueryClient(<Harness />);
    await view.findByText("Sure.");
    expect(view.queryByText(/Step \d+ of \d+/)).toBeNull();
    expect(view.queryByRole("button", { name: "Pause" })).toBeNull();
    expect(view.queryByRole("button", { name: "Stop" })).toBeNull();
  });
  test("a null session shows nothing", async () => {
    reply({ session: null });
    const view = renderWithQueryClient(<Harness />);
    await view.findByText("Sure.");
    expect(view.queryByRole("button", { name: "Pause" })).toBeNull();
  });
  test("a running session shows its step and title with Pause and Stop; Pause sends the pause", async () => {
    reply({ session: session() }, () => session({ state: "paused" }));
    const view = renderWithQueryClient(<Harness />);
    expect(await view.findByText("Step 2 of 5: Mix")).toBeTruthy();
    expect(view.getByRole("button", { name: "Stop" })).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/api/guided-sessions/guided-abc/pause"))).toBe(true));
    expect(await view.findByRole("button", { name: "Resume" })).toBeTruthy();
    expect(view.getByText("Paused")).toBeTruthy();
  });
  test("Back, Next and Start over send the person's own move; Back is off on step 1 and none show while paused", async () => {
    reply({ session: session() }, (url) => session({ current_step: url.endsWith("/advance") ? 3 : 1 }));
    const view = renderWithQueryClient(<Harness />);
    fireEvent.click(await view.findByRole("button", { name: "Next" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/api/guided-sessions/guided-abc/advance"))).toBe(true));
    expect(await view.findByText("Step 3 of 5: Mix")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/guided-sessions/guided-abc/back"))).toBe(true));
    fireEvent.click(await view.findByRole("button", { name: "Start over" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/guided-sessions/guided-abc/restart"))).toBe(true));
    cleanup();
    reply({ session: session({ current_step: 1 }) });
    const first = renderWithQueryClient(<Harness />);
    expect((await first.findByRole("button", { name: "Back" })).hasAttribute("disabled")).toBe(true);
    cleanup();
    reply({ session: session({ state: "paused" }) });
    const paused = renderWithQueryClient(<Harness />);
    await paused.findByRole("button", { name: "Resume" });
    expect(paused.queryByRole("button", { name: "Next" })).toBeNull();
  });
  test("Stop sends cancel and the chip goes away", async () => {
    reply({ session: session() }, () => session({ state: "cancelled" }));
    const view = renderWithQueryClient(<Harness />);
    fireEvent.click(await view.findByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/api/guided-sessions/guided-abc/cancel"))).toBe(true));
    await waitFor(() => expect(view.queryByText("Step 2 of 5: Mix")).toBeNull());
  });
  test("a paused session offers Resume, which sends resume", async () => {
    reply({ session: session({ state: "paused" }) }, () => session());
    const view = renderWithQueryClient(<Harness />);
    fireEvent.click(await view.findByRole("button", { name: "Resume" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/guided-sessions/guided-abc/resume"))).toBe(true));
  });
  test("a change that fails says so and keeps the chip", async () => {
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/current")) return Promise.resolve(Response.json({ session: session() }));
      if (init?.method === "POST") return Promise.resolve(new Response(JSON.stringify({ error: "nope" }), { status: 409 }));
      return Promise.resolve(Response.json({}));
    }) as unknown as typeof fetch;
    const view = renderWithQueryClient(<Harness />);
    fireEvent.click(await view.findByRole("button", { name: "Pause" }));
    expect(await view.findByText("Could not change the guided session. Try again.")).toBeTruthy();
    expect(view.getByText("Step 2 of 5: Mix")).toBeTruthy();
  });
});
