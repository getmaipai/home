// PERCEPT-47: a few seconds of camera frames held in memory; "check this" only after two windows agree; frames gone when the answer returns.
import { expect, test } from "bun:test";
import { createActionWindow, WINDOW_MS } from "@/lib/perception/actionWindow";

const frame = (n: number) => new Uint8Array([n, n, n]);
function make(answers: Array<string | null>) {
  const seen: Uint8Array[][] = [];
  const window = createActionWindow({ judge: async (frames) => { seen.push(frames); const a = answers.shift(); if (a === "boom") throw new Error("no model"); return a ?? null; } });
  return { window, seen };
}
async function fill(window: ReturnType<typeof createActionWindow>, start: number) {
  window.add(frame(1), start); window.add(frame(2), start + 1000);
  return window.check(start + WINDOW_MS);
}

test("two agreeing windows say check this, one never does", async () => {
  const { window } = make(["stove_unattended", "stove_unattended"]);
  expect(await fill(window, 0)).toBeNull();
  expect(await fill(window, WINDOW_MS + 1)).toEqual({ say: "Check this.", action: "stove_unattended" });
});

test("a different or empty window starts the count again", async () => {
  const { window } = make(["a", "b", null, "b"]);
  for (let i = 0; i < 4; i++) expect(await fill(window, i * (WINDOW_MS + 1))).toBeNull();
});

test("frames are gone when the answer returns, also when the judge fails", async () => {
  for (const answers of [["a"], ["boom"]]) {
    const { window, seen } = make(answers);
    await fill(window, 0);
    expect(window.held()).toBe(0);
    expect(seen[0]!.every((f) => f.every((b) => b === 0))).toBe(true);
  }
});

test("old frames fall out and are wiped, and stop drops everything", () => {
  const { window } = make([]);
  const old = frame(9);
  window.add(old, 0);
  window.add(frame(1), WINDOW_MS + 500);
  expect(window.held()).toBe(1);
  expect([...old]).toEqual([0, 0, 0]);
  window.stop();
  expect(window.held()).toBe(0);
});

test("a stop while the judge is looking silences the answer", async () => {
  let release = (_: string) => {};
  let calls = 0;
  const window = createActionWindow({ judge: () => (++calls === 1 ? Promise.resolve("a") : new Promise<string>((done) => { release = done; })) });
  await fill(window, 0);
  const pending = fill(window, WINDOW_MS + 1);
  window.stop();
  release("a");
  expect(await pending).toBeNull();
});
