import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { AssistantRuntimeProvider, useAui, useLocalRuntime, type ChatModelAdapter } from "@assistant-ui/react";
import type { ReactNode } from "react";

import { createReadAloudQueue, type ReadAloudSnapshot, type SentencePlayback, type SentencePlayer } from "@/lib/readAloudQueue";
import { readAloudQueue } from "@/lib/readAloudPlayer";
import { createChatSpeechAdapter } from "./chatSpeechAdapter";
import { ReadAloudBar } from "./ReadAloudBar";
import { readingSession, resetReadingSession } from "@/lib/readingSession";
import { audioSession } from "@/shell/audioSession";

type Queue = typeof readAloudQueue;

/** A player whose done never resolves: the queue stays on the sentence it started. */
function makeFakePlayer() {
  const spoken: string[] = [];
  const player: SentencePlayer = {
    play(sentence: string): SentencePlayback {
      const done = new Promise<void>(() => {});
      done.catch(() => {});
      spoken.push(sentence);
      return { done, pause() {}, resume() {} };
    },
  };
  return { player, spoken };
}

/** The same queue while its first sentence is still on its way, which is when the Element shows its stop button. */
function loadingQueue(inner: Queue): Queue {
  let source: ReadAloudSnapshot = null;
  let view: ReadAloudSnapshot = null;
  return {
    start: inner.start,
    pause: inner.pause,
    resume: inner.resume,
    next: inner.next,
    previous: inner.previous,
    stop: inner.stop,
    subscribe: inner.subscribe,
    lastEnd: inner.lastEnd,
    progress: inner.progress,
    getSnapshot() {
      const now = inner.getSnapshot();
      if (now !== source) {
        source = now;
        view = now ? { sentences: now.sentences, index: now.index, phase: "loading" } : null;
      }
      return view;
    },
  };
}

const NO_MODEL: ChatModelAdapter = { async run() { return { content: [{ type: "text", text: "Fresh reply." }] }; } };
const REPLIES = [
  { role: "user" as const, content: "q1" },
  { role: "assistant" as const, id: "a1", content: "First reply." },
  { role: "user" as const, content: "q2" },
  { role: "assistant" as const, id: "a2", content: "Second reply." },
];
let thread: ReturnType<typeof useAui>;
function Grab() {
  thread = useAui();
  return null;
}
function Harness({ queue, children }: { queue: Queue; children: ReactNode }) {
  const runtime = useLocalRuntime(NO_MODEL, { initialMessages: REPLIES, adapters: { speech: createChatSpeechAdapter(null, queue) } });
  return <AssistantRuntimeProvider runtime={runtime}><Grab />{children}</AssistantRuntimeProvider>;
}
const renderBar = (queue: Queue, bar: ReactNode) => render(<Harness queue={queue}>{bar}</Harness>);
const speak = (id: string) => act(() => { thread.thread().message({ id }).speak(); });

/** A player the test finishes sentence by sentence. */
function makeSteppedPlayer() {
  const spoken: string[] = [];
  const finish: Array<() => void> = [];
  const player: SentencePlayer = {
    play(sentence: string): SentencePlayback {
      spoken.push(sentence);
      const done = new Promise<void>((resolve) => { finish.push(resolve); });
      return { done, pause() {}, resume() {} };
    },
  };
  const end = () => act(async () => { finish.shift()?.(); await Promise.resolve(); });
  return { player, spoken, end };
}

describe("ReadAloudBar player", () => {
  afterEach(() => { cleanup(); audioSession._reset(); resetReadingSession(); });

  test("steps to the next and previous reply", () => {
    const { player, spoken } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    const view = renderBar(queue, <ReadAloudBar queue={queue} />);
    speak("a1");
    // Docked in flow, so it never lies over the composer.
    expect(view.container.querySelector('[data-slot="read-aloud"]')!.getAttribute("data-placement")).toBe("docked");
    expect((view.getByRole("button", { name: "Previous reply" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByRole("button", { name: "Next reply" }));
    expect(spoken).toEqual(["First reply.", "Second reply."]);
    expect((view.getByRole("button", { name: "Next reply" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(view.getByRole("button", { name: "Previous reply" }));
    expect(spoken.at(-1)).toBe("First reply.");
  });

  test("the speed button steps through the speeds of spoken replies", () => {
    const { player } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    const view = renderBar(queue, <ReadAloudBar queue={queue} />);
    speak("a1");
    fireEvent.click(view.getByRole("button", { name: /playback speed, currently 1 times/i }));
    expect(audioSession.speedFor("spoken_reply")).toBe(1.25);
    expect(view.getByRole("button", { name: /playback speed, currently 1.25 times/i })).toBeTruthy();
  });

  test("without keep reading the player goes away when the reply ends", async () => {
    const { player, spoken, end } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    const view = renderBar(queue, <ReadAloudBar queue={queue} />);
    speak("a1");
    await end();
    expect(view.queryByRole("button", { name: "Play" })).toBeNull();
    expect(spoken).toEqual(["First reply."]);
  });

  test("keep reading goes on to later replies and waits for new ones", async () => {
    const { player, spoken, end } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    const view = renderBar(queue, <ReadAloudBar queue={queue} />);
    speak("a1");
    fireEvent.click(view.getByRole("button", { name: "Keep reading" }));
    await end();
    expect(spoken).toEqual(["First reply.", "Second reply."]);
    await end();
    // Nothing left: the player stays, ready for the next one.
    expect(view.getByRole("button", { name: "Play" })).toBeTruthy();
    act(() => { thread.thread().append("q3"); });
    await waitFor(() => expect(spoken.at(-1)).toBe("Fresh reply."));
  });

  test("keep reading stays quiet while replies are already spoken as they arrive", async () => {
    const { player, spoken, end } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    const view = renderBar(queue, <ReadAloudBar queue={queue} autoSpoken />);
    speak("a1");
    expect(view.queryByRole("button", { name: "Keep reading" })).toBeNull();
    await end();
    expect(spoken).toEqual(["First reply."]);
  });

  test("stop closes a player that is waiting for the next reply", async () => {
    const { player, end } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    const view = renderBar(queue, <ReadAloudBar queue={queue} />);
    speak("a2");
    fireEvent.click(view.getByRole("button", { name: "Keep reading" }));
    await end();
    fireEvent.click(view.getByRole("button", { name: "Stop" }));
    expect(view.queryByRole("button", { name: "Play" })).toBeNull();
  });
});

describe("ReadAloudBar and a new message", () => {
  afterEach(() => { cleanup(); audioSession._reset(); resetReadingSession(); });

  test("a send while listening stops the old reply and reads the new one", async () => {
    const { player, spoken } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    renderBar(queue, <ReadAloudBar queue={queue} />);
    speak("a1");
    act(() => { thread.thread().append("q3"); });
    await waitFor(() => expect(spoken).toEqual(["First reply.", "Fresh reply."]));
  });

  test("a send while paused leaves the reading where it is", async () => {
    const { player, spoken } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    renderBar(queue, <ReadAloudBar queue={queue} />);
    speak("a1");
    act(() => { queue.pause(); });
    await act(async () => { thread.thread().append("q3"); await new Promise((r) => setTimeout(r, 30)); });
    expect(spoken).toEqual(["First reply."]);
  });

  test("with replies already spoken as they arrive, a send only stops the old one", async () => {
    const { player, spoken } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    renderBar(queue, <ReadAloudBar queue={queue} autoSpoken />);
    speak("a1");
    await act(async () => { thread.thread().append("q3"); await new Promise((r) => setTimeout(r, 30)); });
    expect(spoken).toEqual(["First reply."]);
    expect(queue.getSnapshot()).toBeNull();
  });

  test("keep reading stays on through the move and through leaving and coming back", async () => {
    const { player, spoken } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    const first = renderBar(queue, <ReadAloudBar queue={queue} />);
    speak("a1");
    fireEvent.click(first.getByRole("button", { name: "Keep reading" }));
    act(() => { thread.thread().append("q3"); });
    await waitFor(() => expect(spoken.at(-1)).toBe("Fresh reply."));
    expect(first.getByRole("button", { name: "Keep reading" }).getAttribute("aria-pressed")).toBe("true");
    first.unmount();
    const again = renderBar(queue, <ReadAloudBar queue={queue} />);
    expect(again.getByRole("button", { name: "Keep reading" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("ReadAloudBar spoken word", () => {
  afterEach(() => { cleanup(); audioSession._reset(); resetReadingSession(); });

  test("lights the word as the audio reaches it", async () => {
    let at = 0;
    const player: SentencePlayer = { play: () => ({ done: new Promise<void>(() => {}), pause() {}, resume() {}, progress: () => at }) };
    const queue = createReadAloudQueue(player);
    const view = renderBar(queue, <ReadAloudBar queue={queue} />);
    speak("a1");
    const spoken = () => view.container.querySelector('[data-spoken="true"]')?.textContent?.trim();
    await waitFor(() => expect(spoken()).toBe("First"));
    at = 0.9;
    await waitFor(() => expect(spoken()).toBe("reply."));
  });
});

describe("ReadAloudBar on return to the chat", () => {
  afterEach(() => { cleanup(); audioSession._reset(); resetReadingSession(); });

  test("finds the reply being read when the chat came back with new message ids", async () => {
    const { player } = makeSteppedPlayer();
    const queue = createReadAloudQueue(player);
    readingSession.set({ messageId: "an-id-from-before" });
    act(() => { queue.start("Second reply."); });
    const view = renderBar(queue, <ReadAloudBar queue={queue} />);
    expect((await view.findByRole("button", { name: "Previous reply" }) as HTMLButtonElement).disabled).toBe(false);
    act(() => { queue.stop(); });
  });
});

describe("ReadAloudBar", () => {
  afterEach(cleanup);

  test("renders nothing while no reading runs", () => {
    const { player } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    const { container } = renderBar(queue, <ReadAloudBar queue={queue} />);
    expect(container.innerHTML).toBe("");
  });

  test("shows every sentence once reading starts", () => {
    const { player, spoken } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    const { getAllByTestId } = renderBar(queue, <ReadAloudBar queue={queue} />);
    act(() => {
      queue.start("One. Two.");
    });
    const rows = getAllByTestId("read-aloud-sentence");
    expect(rows.map((row) => row.textContent)).toEqual(["One.", "Two."]);
    expect(spoken).toEqual(["One."]);
  });

  test("the stop button clears the bar", () => {
    const { player } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    const { container, getAllByTestId, getByRole } = renderBar(queue, <ReadAloudBar queue={loadingQueue(queue)} />);
    act(() => {
      queue.start("One. Two.");
    });
    expect(getAllByTestId("read-aloud-sentence")).toHaveLength(2);
    fireEvent.click(getByRole("button", { name: /stop/i }));
    expect(container.innerHTML).toBe("");
  });
});