import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

import { createReadAloudQueue, type ReadAloudSnapshot, type SentencePlayback, type SentencePlayer } from "@/lib/readAloudQueue";
import { readAloudQueue } from "@/lib/readAloudPlayer";
import { ReadAloudBar } from "./ReadAloudBar";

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

describe("ReadAloudBar", () => {
  afterEach(cleanup);

  test("renders nothing while no reading runs", () => {
    const { player } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    const { container } = render(<ReadAloudBar queue={queue} />);
    expect(container.innerHTML).toBe("");
  });

  test("shows every sentence once reading starts", () => {
    const { player, spoken } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    const { getAllByTestId } = render(<ReadAloudBar queue={queue} />);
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
    const { container, getAllByTestId, getByRole } = render(<ReadAloudBar queue={loadingQueue(queue)} />);
    act(() => {
      queue.start("One. Two.");
    });
    expect(getAllByTestId("read-aloud-sentence")).toHaveLength(2);
    fireEvent.click(getByRole("button", { name: /stop/i }));
    expect(container.innerHTML).toBe("");
  });
});