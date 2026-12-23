import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { AssistantRuntimeProvider, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { ReplyAnnouncer } from "@/shell/ReplyAnnouncer";

afterEach(cleanup);

let release: (() => void) | undefined;
let runtimeRef: ReturnType<typeof useLocalRuntime> | undefined;
const adapter: ChatModelAdapter = {
  run: async function* () {
    yield { content: [{ type: "text", text: "Part" }] };
    await new Promise<void>((resolve) => { release = resolve; });
    yield { content: [{ type: "text", text: "Part and the rest" }], metadata: { custom: { answered_by: { companion_id: "rivet", name: "Rivet" } } } };
  },
};
function Harness() {
  const runtime = useLocalRuntime(adapter);
  runtimeRef = runtime;
  return <AssistantRuntimeProvider runtime={runtime}><ReplyAnnouncer /></AssistantRuntimeProvider>;
}
const region = (c: HTMLElement) => c.querySelector<HTMLElement>('[role="status"]');

test("a polite status region announces one finished reply with the companion's name and stays quiet while streaming", async () => {
  const view = render(<Harness />);
  const live = region(view.container)!;
  expect(live.getAttribute("aria-live")).toBe("polite");
  expect(live.className).toContain("sr-only");
  expect(live.textContent).toBe("");
  const texts: string[] = [];
  new MutationObserver(() => texts.push(live.textContent ?? "")).observe(live, { childList: true, characterData: true, subtree: true });
  act(() => { runtimeRef!.thread.append("hello"); });
  await waitFor(() => expect(release).toBeDefined());
  await new Promise((r) => setTimeout(r, 20));
  expect(live.textContent).toBe("");
  await act(async () => { release!(); });
  await waitFor(() => expect(live.textContent).toBe("Reply ready from Rivet"));
  await new Promise((r) => setTimeout(r, 20));
  expect(texts.filter((t) => t !== "")).toEqual(["Reply ready from Rivet"]);
});
