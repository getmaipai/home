// The word being said is highlighted in read aloud, following the sentence's own audio.
import { afterEach, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ReadAloudBar } from "@/apps/chat/ReadAloudBar";
import { createReadAloudQueue } from "@/lib/readAloudQueue";

afterEach(cleanup);

test("the word at the audio's position is highlighted", async () => {
  const queue = createReadAloudQueue({ play: () => ({ done: new Promise<void>(() => {}), pause() {}, resume() {}, progress: () => 0.5 }) });
  const view = render(<ReadAloudBar queue={queue} />);
  queue.start("aa bbbbbb cc.");
  await waitFor(() => expect(view.container.querySelector("[data-spoken=true]")?.textContent?.trim()).toBe("bbbbbb"));
  queue.stop();
});
