import { describe, expect, test, afterEach, mock, spyOn } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { AssistantRuntimeProvider, useLocalRuntime, type AttachmentAdapter } from "@assistant-ui/react";
import { ShareIntake } from "@/shell/ShareIntake";
import { notify } from "@/lib/notify";
import type { SharedContent } from "@/lib/share/shareStash";

afterEach(() => cleanup());

const added: string[] = [];
const attachments: AttachmentAdapter = {
  accept: "text/plain",
  add: async ({ file }) => { added.push(file.name); return { id: file.name, type: "file", name: file.name, contentType: file.type, file, status: { type: "requires-action", reason: "composer-send" } }; },
  send: async (a) => ({ ...a, status: { type: "complete" }, content: [] }),
  remove: async () => {},
};

function mount(url: string, take: (personId: string) => Promise<SharedContent | null>) {
  const state: { runtime?: ReturnType<typeof useLocalRuntime>; search?: string } = {};
  function Probe() { state.search = useLocation().search; return null; }
  function Harness() {
    const runtime = useLocalRuntime({ async *run() { yield { content: [] }; } }, { adapters: { attachments } });
    state.runtime = runtime;
    return <AssistantRuntimeProvider runtime={runtime}><ShareIntake personId="p1" ready take={take} /><Probe /></AssistantRuntimeProvider>;
  }
  render(<MemoryRouter initialEntries={[url]}><Harness /></MemoryRouter>);
  return state;
}

describe("ShareIntake", () => {
  test("puts shared text and files in the composer as an unsent draft, then drops the flag", async () => {
    added.length = 0;
    const take = mock(async () => ({ text: "hello\nhttps://example.com", files: [new File(["x"], "a.txt", { type: "text/plain" })] }));
    const state = mount("/chat?shared=1", take);
    await waitFor(() => expect(state.runtime!.thread.composer.getState().text).toBe("hello\nhttps://example.com"));
    await waitFor(() => expect(added).toEqual(["a.txt"]));
    expect(take).toHaveBeenCalledWith("p1");
    await waitFor(() => expect(state.search).toBe(""));
    expect(state.runtime!.thread.getState().messages).toHaveLength(0);
  });
  test("does nothing without the flag", async () => {
    const take = mock(async () => null);
    mount("/chat", take);
    await new Promise((r) => setTimeout(r, 20));
    expect(take).not.toHaveBeenCalled();
  });
  test("says what to do when nobody was signed in at share time", async () => {
    const problem = spyOn(notify, "warning");
    mount("/chat?shared=signed-out", async () => null);
    await waitFor(() => expect(problem).toHaveBeenCalled());
    expect(String(problem.mock.calls[0]![0])).toContain("Sign in");
    problem.mockRestore();
  });
});
