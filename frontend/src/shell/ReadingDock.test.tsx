import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { AssistantRuntimeProvider, useAui, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import { MemoryRouter, useLocation } from "react-router-dom";

import { createReadAloudQueue, type SentencePlayback, type SentencePlayer } from "@/lib/readAloudQueue";
import { createChatSpeechAdapter } from "@/apps/chat/chatSpeechAdapter";
import { ReadAloudBar } from "@/apps/chat/ReadAloudBar";
import { resetReadingSession } from "@/lib/readingSession";
import { ReadingDock } from "./ReadingDock";

type Queue = ReturnType<typeof createReadAloudQueue>;
const calls: string[] = [];
const browserAt = (url: string) => (window as unknown as { happyDOM: { setURL(next: string): void } }).happyDOM.setURL(url);
const player: SentencePlayer = {
  play(sentence: string): SentencePlayback {
    calls.push(`play ${sentence}`);
    return { done: new Promise<void>(() => {}), pause() { calls.push("pause"); }, resume() {} };
  },
};
const NO_MODEL: ChatModelAdapter = { async run() { return { content: [] }; } };
let thread: ReturnType<typeof useAui>;
let address = "";
function Grab() { thread = useAui(); return null; }
function Where() { const location = useLocation(); address = location.pathname + location.search; return null; }
function Chat({ queue }: { queue: Queue }) {
  const runtime = useLocalRuntime(NO_MODEL, { initialMessages: [{ role: "assistant", id: "a1", content: "One. Two." }], adapters: { speech: createChatSpeechAdapter(null, queue) } });
  return <AssistantRuntimeProvider runtime={runtime}><Grab /><ReadAloudBar queue={queue} /></AssistantRuntimeProvider>;
}
function App({ queue, chat }: { queue: Queue; chat: boolean }) {
  return <MemoryRouter><Where />{chat ? <Chat queue={queue} /> : null}<ReadingDock queue={queue} /></MemoryRouter>;
}

describe("ReadingDock", () => {
  const before = window.location.href;
  afterEach(() => { cleanup(); resetReadingSession(); calls.length = 0; browserAt(before); });

  test("playback goes on after leaving the chat, with pause, skip, stop and a way back", () => {
    browserAt("http://localhost/chat?conversation=c1");
    const queue = createReadAloudQueue(player);
    const view = render(<App queue={queue} chat />);
    act(() => { thread.thread().message({ id: "a1" }).speak(); });
    // The chat's own player is the only one while the chat is up.
    expect(view.container.querySelectorAll('[data-slot="read-aloud"]')).toHaveLength(1);
    expect(view.queryByRole("button", { name: "Open chat" })).toBeNull();

    view.rerender(<App queue={queue} chat={false} />);
    expect(queue.getSnapshot()?.phase).toBe("playing");
    fireEvent.click(view.getByRole("button", { name: "Open chat" }));
    expect(address).toBe("/chat?conversation=c1");
    fireEvent.click(view.getByRole("button", { name: "Next sentence" }));
    expect(calls.at(-1)).toBe("play Two.");
    fireEvent.click(view.getByRole("button", { name: "Pause" }));
    expect(queue.getSnapshot()?.phase).toBe("paused");
    fireEvent.click(view.getByRole("button", { name: "Stop" }));
    expect(queue.getSnapshot()).toBeNull();
    expect(view.container.querySelector('[data-slot="read-aloud"]')).toBeNull();
  });
});
