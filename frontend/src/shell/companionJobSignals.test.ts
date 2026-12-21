import { expect, test } from "bun:test";
import { companionJobSignals } from "./companionJobSignals";

test("background rows become the avatar's job signals", () => {
  const out = companionJobSignals([
    { id: "a", kind: "errand", state: "working" },
    { id: "b", kind: "video", state: "done" },
    { id: "c", kind: "ask", state: "waiting", needs_you: true },
  ]);
  expect(out.jobRunning).toBe(true);
  expect(out.jobWaiting).toBe(true);
  expect([...out.runningJobIds]).toEqual(["a"]);
  expect([...out.doneJobIds]).toEqual(["b"]);
});

test("chats, schedules and watches are not background work", () => {
  const out = companionJobSignals([
    { id: "c", kind: "chat", state: "running" },
    { id: "s", kind: "schedule", state: "active" },
    { id: "w", kind: "watch", state: "watching" },
  ]);
  expect(out.jobRunning).toBe(false);
  expect(out.jobWaiting).toBe(false);
});

test("a waiting errand needs the person", () => {
  expect(companionJobSignals([{ id: "e", kind: "errand", state: "waiting" }]).jobWaiting).toBe(true);
});
