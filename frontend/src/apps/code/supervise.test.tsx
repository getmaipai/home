// W1-A (SC2a, SC1 remainder): Escape twice stops a Code turn; the live line counts what runs. Written first; fails until the code exists.
import { afterEach, expect, mock, setSystemTime, test } from "bun:test";
import type { AssistantClient } from "@assistant-ui/react";
import { registerChatShortcuts } from "@/shell/pages/chatShortcuts";
import { runningWords, stageOf } from "./codeTranscript";
import type { CodeMessage } from "./codeApi";

afterEach(() => setSystemTime());

function esc(init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}
function setup(doubleEscape: boolean | undefined, isRunning = true) {
  const cancelRun = mock(() => {});
  const cleanup = registerChatShortcuts({ aui: { thread: { cancelRun } } as unknown as AssistantClient, isRunning, unavailable: false, setReferenceOpen: () => {}, doubleEscape });
  return { cancelRun, cleanup };
}

test("with doubleEscape, one Escape stops nothing", () => {
  setSystemTime(new Date("2026-12-15T10:00:00Z"));
  const { cancelRun, cleanup } = setup(true);
  esc(); cleanup();
  expect(cancelRun).toHaveBeenCalledTimes(0);
});
test("with doubleEscape, two Escapes 300 ms apart stop once", () => {
  setSystemTime(new Date("2026-12-15T10:00:00.000Z"));
  const { cancelRun, cleanup } = setup(true);
  esc();
  setSystemTime(new Date("2026-12-15T10:00:00.300Z"));
  esc();
  setSystemTime(new Date("2026-12-15T10:00:00.400Z"));
  esc(); // a third press starts a new pair, it does not stop again
  cleanup();
  expect(cancelRun).toHaveBeenCalledTimes(1);
});
test("with doubleEscape, two Escapes 2 s apart stop nothing", () => {
  setSystemTime(new Date("2026-12-15T10:00:00.000Z"));
  const { cancelRun, cleanup } = setup(true);
  esc();
  setSystemTime(new Date("2026-12-15T10:00:02.000Z"));
  esc(); cleanup();
  expect(cancelRun).toHaveBeenCalledTimes(0);
});
test("with doubleEscape, an Escape that an open dialog already used does not count", () => {
  setSystemTime(new Date("2026-12-15T10:00:00.000Z"));
  const { cancelRun, cleanup } = setup(true);
  const first = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  first.preventDefault();
  window.dispatchEvent(first);
  const second = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  second.preventDefault();
  window.dispatchEvent(second);
  cleanup();
  expect(cancelRun).toHaveBeenCalledTimes(0);
});
test("without doubleEscape (Chat), one Escape still stops", () => {
  const { cancelRun, cleanup } = setup(undefined);
  esc(); cleanup();
  expect(cancelRun).toHaveBeenCalledTimes(1);
});
test("doubleEscape does nothing when no turn is running", () => {
  setSystemTime(new Date("2026-12-15T10:00:00.000Z"));
  const { cancelRun, cleanup } = setup(true, false);
  esc(); esc(); cleanup();
  expect(cancelRun).toHaveBeenCalledTimes(0);
});

const tool = (t: "command" | "file_write" | "read", status: "running" | "done" | "failed", n: number) => ({ type: "tool" as const, tool: t, status, summary: `${t} ${n}` });
const msg = (role: "user" | "agent", parts: CodeMessage["parts"], id: string): CodeMessage => ({ id, role, parts, created_at: "2026-12-15T10:00:00Z" } as CodeMessage);

test("runningWords counts what runs since the person's latest message", () => {
  const list = [
    msg("user", [{ type: "text", text: "go" }], "u1"),
    msg("agent", [tool("command", "running", 1), tool("command", "running", 2), tool("command", "running", 3), tool("command", "done", 4)], "a1"),
  ];
  expect(runningWords(list)).toBe("Running 3 commands");
  expect(stageOf("working", null, list)).toBe("Running 3 commands");
});
test("runningWords: one command, files, both, none", () => {
  const user = msg("user", [{ type: "text", text: "go" }], "u1");
  expect(runningWords([user, msg("agent", [tool("command", "running", 1)], "a")])).toBe("Running a command");
  expect(runningWords([user, msg("agent", [tool("file_write", "running", 1), tool("file_write", "running", 2)], "a")])).toBe("Writing 2 files");
  expect(runningWords([user, msg("agent", [tool("file_write", "running", 1)], "a")])).toBe("Writing a file");
  expect(runningWords([user, msg("agent", [tool("command", "running", 1), tool("file_write", "running", 2), tool("file_write", "running", 3)], "a")])).toBe("Running a command, writing 2 files");
  expect(runningWords([user, msg("agent", [tool("command", "done", 1)], "a")])).toBeNull();
  expect(runningWords([])).toBeNull();
});
test("runningWords ignores what ran before the person's latest message", () => {
  const list = [msg("agent", [tool("command", "running", 1)], "a0"), msg("user", [{ type: "text", text: "next" }], "u2")];
  expect(runningWords(list)).toBeNull();
});
