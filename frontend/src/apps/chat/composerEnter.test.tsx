import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AssistantRuntimeProvider, ComposerPrimitive, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ComposerDictationWaveform } from "@/apps/chat/composerDictationWaveform";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { resetEnterSendsForTests } from "@/apps/chat/useEnterSends";
import type { Roster } from "@/lib/api";

let runs = 0;
const adapter: ChatModelAdapter = { async *run() { runs += 1; yield { content: [] }; } };
const person = { id: "p1" } as Roster;

function Harness() {
  const runtime = useLocalRuntime(adapter);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <WakeWordPersonContext.Provider value={person}>
        <ComposerPrimitive.Root><ComposerDictationWaveform /></ComposerPrimitive.Root>
      </WakeWordPersonContext.Provider>
    </AssistantRuntimeProvider>
  );
}

const realFetch = globalThis.fetch;
const realMatchMedia = window.matchMedia;
function setup(isTouch: boolean, setting?: "on" | "off") {
  runs = 0;
  resetEnterSendsForTests();
  window.matchMedia = ((q: string) => ({ matches: isTouch && q.includes("coarse"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/settings")) return Promise.resolve(Response.json(setting ? [{ key: "ui.enter_sends", value: setting }] : []));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  window.matchMedia = realMatchMedia;
  resetEnterSendsForTests(); // later files send with Enter as the same person
});

async function type(view: ReturnType<typeof render>, init: KeyboardEventInit) {
  const input = view.getByLabelText("Message input") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "hello" } });
  fireEvent.keyDown(input, { key: "Enter", ...init });
  await new Promise((r) => setTimeout(r, 60));
}

describe("composer Enter key", () => {
  test("desktop: Enter sends", async () => {
    const view = setup(false);
    await type(view, {});
    expect(runs).toBe(1);
  });
  test("desktop: Shift+Enter does not send", async () => {
    const view = setup(false);
    await type(view, { shiftKey: true });
    expect(runs).toBe(0);
  });
  test("phone: Return does not send", async () => {
    const view = setup(true);
    await type(view, {});
    expect(runs).toBe(0);
  });
  test("phone with Enter sends on: Return sends once the setting loads", async () => {
    const view = setup(true, "on");
    await new Promise((r) => setTimeout(r, 60));
    await type(view, {});
    await waitFor(() => expect(runs).toBe(1));
  });
  test("desktop with Enter sends off: Enter does not send, Ctrl+Enter does", async () => {
    const view = setup(false, "off");
    await new Promise((r) => setTimeout(r, 60));
    await type(view, {});
    expect(runs).toBe(0);
    await type(view, { ctrlKey: true });
    await waitFor(() => expect(runs).toBe(1));
  });
});
