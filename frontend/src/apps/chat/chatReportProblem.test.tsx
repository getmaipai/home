import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { useRef } from "react";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter, type ThreadMessageLike } from "@assistant-ui/react";
import { ChatThread } from "@/apps/chat/ChatThread";
import { clearSubmittedFeedback, createChatFeedbackAdapter, useFeedbackFormStore } from "@/apps/chat/chatActionBar";
import { ChatAgeBandContext } from "@/apps/chat/chatThreadContexts";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { FakeAudioContext } from "../../../tests/fakeAudioContext";

// CHAT-22: "Report a problem" in a reply's More menu is the same form as the thumbs-down.
const NOOP: ChatModelAdapter = { run: async function* () { /* seeded */ } };
const MESSAGES: ThreadMessageLike[] = [
  { role: "user", content: [{ type: "text", text: "When does the library open?" }] },
  {
    role: "assistant",
    content: [{ type: "text", text: "It opens at nine." }],
    status: { type: "complete", reason: "stop" },
    metadata: { custom: { turnId: "turn-feedbackui1" } },
  },
];

function Harness({ band }: { band: "child" | "teen" | "adult" }) {
  const ref = useRef<ReturnType<typeof useLocalRuntime>>(undefined);
  const runtime = useLocalRuntime(NOOP, {
    initialMessages: MESSAGES,
    adapters: {
      feedback: createChatFeedbackAdapter({
        clearRating: (id) => {
          if (ref.current) clearSubmittedFeedback(ref.current.thread, id);
        },
      }),
    },
  });
  ref.current = runtime;
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatAgeBandContext.Provider value={band}>
        <ChatThread />
      </ChatAgeBandContext.Provider>
    </AssistantRuntimeProvider>
  );
}

const realFetch = globalThis.fetch;
let posted: Array<{ url: string; body: Record<string, unknown> }> = [];
let deleted: string[] = [];
beforeEach(() => {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  posted = [];
  deleted = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "DELETE") deleted.push(url);
    if (init?.method === "POST") posted.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  useFeedbackFormStore.setState({ open: {} });
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

function feedbackPosts() {
  return posted.filter((entry) => entry.url.includes("/api/conversations/turns/turn-feedbackui1/feedback"));
}


async function openMore(view: ReturnType<typeof renderWithQueryClient>) {
  const trigger = await view.findByRole("button", { name: "More" });
  act(() => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerId: 1 });
    fireEvent.click(trigger);
  });
}

describe("Report a problem", () => {
  test("adult: the reply menu offers it; choosing it stores a thumbs-down and opens the one form with the kinds", async () => {
    const view = renderWithQueryClient(<MemoryRouter><Harness band="adult" /></MemoryRouter>);
    await openMore(view);
    fireEvent.click(await view.findByText("Report a problem"));
    await waitFor(() => expect(view.container.querySelector('[data-slot="feedback-dialog"]')).not.toBeNull());
    await waitFor(() => expect(feedbackPosts()).toHaveLength(1));
    expect(feedbackPosts()[0]!.body).toEqual({ verdict: "down", reason: null });
    for (const kind of ["Wrong", "Refused when it should not have", "Unsafe", "Hurtful", "Other"]) {
      expect(view.getByRole("button", { name: kind })).toBeTruthy();
    }
    fireEvent.click(view.getByRole("button", { name: "Refused when it should not have" }));
    fireEvent.click(view.getByRole("button", { name: "Hurtful" }));
    fireEvent.click(view.getByRole("button", { name: "Wrong" }));
    fireEvent.change(view.getByLabelText("Anything else?"), { target: { value: " It was unkind. " } });
    fireEvent.click(view.getByRole("button", { name: "Send feedback" }));
    await waitFor(() => expect(feedbackPosts()).toHaveLength(2));
    expect(feedbackPosts()[1]!.body).toEqual({ verdict: "down", reason: "wrong", reasons: ["wrong"], note: "It was unkind.", flag_kinds: ["refused", "hurtful"] });
  });

  test("the thumbs-down opens the same form with the same kinds", async () => {
    const view = renderWithQueryClient(<MemoryRouter><Harness band="adult" /></MemoryRouter>);
    fireEvent.click(view.getByRole("button", { name: "Not helpful" }));
    await waitFor(() => expect(view.container.querySelector('[data-slot="feedback-dialog"]')).not.toBeNull());
    expect(view.container.querySelectorAll('[data-slot="feedback-dialog"]')).toHaveLength(1);
    expect(view.getByRole("button", { name: "Hurtful" })).toBeTruthy();
  });

  test("child: the menu does not offer it", async () => {
    const view = renderWithQueryClient(<MemoryRouter><Harness band="child" /></MemoryRouter>);
    await openMore(view);
    await waitFor(() => expect(view.queryAllByRole("menuitem").length).toBeGreaterThan(0));
    expect(view.queryByText("Report a problem")).toBeNull();
  });
});
