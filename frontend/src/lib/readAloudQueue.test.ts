import { describe, expect, test } from "bun:test";

import { createReadAloudQueue, splitSentences, type SentencePlayback, type SentencePlayer } from "./readAloudQueue";

type FakePlayback = SentencePlayback & {
  pauseCalls: number;
  resumeCalls: number;
  resolve(): void;
  reject(err: Error): void;
};

function makeFakePlayer() {
  const spoken: string[] = [];
  const signals: AbortSignal[] = [];
  const playbacks: FakePlayback[] = [];
  const player: SentencePlayer = {
    play(sentence: string, signal: AbortSignal) {
      let settle!: () => void;
      let fail!: (err: Error) => void;
      const done = new Promise<void>((res, rej) => {
        settle = res;
        fail = rej;
      });
      // Keep bun quiet about late rejections when a playback is aborted.
      done.catch(() => {});
      const playback: FakePlayback = {
        done,
        pauseCalls: 0,
        resumeCalls: 0,
        pause() {
          this.pauseCalls += 1;
        },
        resume() {
          this.resumeCalls += 1;
        },
        resolve() {
          settle();
        },
        reject(err: Error) {
          fail(err);
        },
      } as FakePlayback;
      spoken.push(sentence);
      signals.push(signal);
      playbacks.push(playback);
      return playback;
    },
  };
  return { player, spoken, signals, playbacks };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function at<T>(list: T[], i: number): T {
  const item = list[i];
  if (!item) throw new Error(`missing playback ${i}`);
  return item;
}

describe("splitSentences", () => {
  test("drops fenced blocks and $ command lines entirely", () => {
    const out = splitSentences(
      [
        "First sentence.",
        "```sh",
        "$ rm -rf x",
        "echo done",
        "```",
        "$ ls -la",
        "Second one!",
      ].join("\n"),
    );
    expect(out).toEqual(["First sentence.", "Second one!"]);
    expect(out.join(" ")).not.toContain("rm -rf");
  });

  test("splits on . ! ? at space or end and on blank lines", () => {
    const out = splitSentences("One. Two! Three?\n\nFour.");
    expect(out).toEqual(["One.", "Two!", "Three?", "Four."]);
  });

  test("strips markdown marks and link targets", () => {
    const out = splitSentences("**Bold** _it_ `code` # heading > quote [text](https://example.com/page).");
    expect(out).toEqual(["Bold it code heading quote text."]);
  });

  test("drops a line that is only one inline code span", () => {
    const out = splitSentences("Keep this.\n`only-code`\nAlso keep.");
    expect(out).toEqual(["Keep this.", "Also keep."]);
  });
});

describe("createReadAloudQueue", () => {
  test("plays sentences in order with index tracking", async () => {
    const { player, spoken, playbacks } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    const ends: string[] = [];
    queue.start("Alpha. Beta. Gamma.", (reason) => ends.push(reason));
    expect(queue.getSnapshot()).toEqual({ sentences: ["Alpha.", "Beta.", "Gamma."], index: 0, phase: "playing" });
    await tick();
    expect(spoken).toEqual(["Alpha."]);
    at(playbacks, 0).resolve();
    await tick();
    expect(spoken).toEqual(["Alpha.", "Beta."]);
    expect(queue.getSnapshot()?.index).toBe(1);
    at(playbacks, 1).resolve();
    await tick();
    expect(spoken).toEqual(["Alpha.", "Beta.", "Gamma."]);
    expect(queue.getSnapshot()?.index).toBe(2);
    at(playbacks, 2).resolve();
    await tick();
    expect(ends).toEqual(["finished"]);
    expect(queue.getSnapshot()).toBeNull();
  });

  test("getSnapshot returns the same object until something changes", () => {
    const { player } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    queue.start("One. Two.");
    const first = queue.getSnapshot();
    expect(queue.getSnapshot()).toBe(first);
    queue.pause();
    const paused = queue.getSnapshot();
    expect(paused).not.toBe(first);
    expect(paused?.phase).toBe("paused");
    queue.resume();
    expect(queue.getSnapshot()?.phase).toBe("playing");
  });

  test("pause and resume call the active playback", async () => {
    const { player, playbacks } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    queue.start("Solo.");
    const playback = at(playbacks, 0);
    queue.pause();
    queue.resume();
    expect(playback.pauseCalls).toBe(1);
    expect(playback.resumeCalls).toBe(1);
    expect(queue.getSnapshot()?.phase).toBe("playing");
    playback.resolve();
    await tick();
    expect(queue.getSnapshot()).toBeNull();
  });

  test("next skips ahead and aborts the current sentence", async () => {
    const { player, spoken, signals, playbacks } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    queue.start("One. Two. Three.");
    queue.next();
    expect(at(signals, 0).aborted).toBe(true);
    expect(spoken).toEqual(["One.", "Two."]);
    expect(queue.getSnapshot()?.index).toBe(1);
    at(playbacks, 1).resolve();
    await tick();
    expect(spoken).toEqual(["One.", "Two.", "Three."]);
  });

  test("previous goes back and restarts the first sentence", async () => {
    const { player, spoken, playbacks } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    queue.start("One. Two. Three.");
    queue.next();
    queue.previous();
    expect(spoken).toEqual(["One.", "Two.", "One."]);
    expect(queue.getSnapshot()?.index).toBe(0);
    queue.previous();
    expect(spoken).toEqual(["One.", "Two.", "One.", "One."]);
    expect(queue.getSnapshot()?.index).toBe(0);
    at(playbacks, 3).resolve();
    await tick();
    expect(spoken).toEqual(["One.", "Two.", "One.", "One.", "Two."]);
  });

  test("stop cancels and reports cancelled", async () => {
    const { player, signals, playbacks } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    const ends: string[] = [];
    queue.start("One. Two.", (reason) => ends.push(reason));
    queue.stop();
    expect(at(signals, 0).aborted).toBe(true);
    expect(ends).toEqual(["cancelled"]);
    expect(queue.getSnapshot()).toBeNull();
    at(playbacks, 0).resolve();
    await tick();
    expect(ends).toEqual(["cancelled"]);
  });

  test("a second start cancels the old run", async () => {
    const { player, spoken, signals, playbacks } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    const ends: string[] = [];
    queue.start("Old one. Old two.", (reason) => ends.push(reason));
    queue.start("New text.", (reason) => ends.push(reason));
    expect(at(signals, 0).aborted).toBe(true);
    expect(ends).toEqual(["cancelled"]);
    expect(spoken).toEqual(["Old one.", "New text."]);
    expect(queue.getSnapshot()).toEqual({ sentences: ["New text."], index: 0, phase: "playing" });
    at(playbacks, 1).resolve();
    await tick();
    expect(ends).toEqual(["cancelled", "finished"]);
  });

  test("a rejected done that was not aborted reports error", async () => {
    const { player, playbacks } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    const ends: string[] = [];
    queue.start("Boom. Next.", (reason) => ends.push(reason));
    at(playbacks, 0).reject(new Error("voice failed"));
    await tick();
    expect(ends).toEqual(["error"]);
    expect(queue.getSnapshot()).toBeNull();
  });

  test("subscribe notifies listeners and unsubscribes", () => {
    const { player } = makeFakePlayer();
    const queue = createReadAloudQueue(player);
    let calls = 0;
    const unsubscribe = queue.subscribe(() => {
      calls += 1;
    });
    queue.start("One. Two.");
    expect(calls).toBeGreaterThan(0);
    const before = calls;
    unsubscribe();
    queue.next();
    expect(calls).toBe(before);
  });
});