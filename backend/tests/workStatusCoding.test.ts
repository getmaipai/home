// PREP-31 slice 9: the coding supplier: state words, needs you, the plan's tasks, results from facts the hub observed, and a claim that does not hold up.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTurnHost } from "@/lib/codingBridge";
import { recordCodingEvent } from "@/lib/codingEvents";
import { acceptPlan } from "@/lib/codingPlan";
import { addCheckpoint, createCodingSession, updateSession } from "@/lib/codingSessions";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { workStatus } from "@/lib/workStatus";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

function setup() {
  rig = startRig();
  const me = owner();
  const session = createCodingSession(me, input({ mode: "ask" }));
  const host = createTurnHost({ sessionId: session.id, personId: me.id, signal: new AbortController().signal });
  const read = () => workStatus(me, { kind: "coding", id: session.id })!;
  const row = (id: string) => read().results.find((r) => r.id === id);
  return { me, session, host, read, row };
}
const done = (text: string) => ({ text, state: "done" as const });

describe("the coding supplier", () => {
  test("a new session is quiet and empty", () => {
    const t = setup();
    expect(t.read()).toMatchObject({ state: "quiet", tasks: [], results: [], needs_you: [], own_progress: null, progress: null });
  });

  test("tests pass, then a file is written: the result says stale and a finished claim is questioned", async () => {
    const t = setup();
    acceptPlan(t.session.id, [done("Sort newest first")], "acp_plan");
    updateSession(t.session.id, { tests: { exit: 0, summary: "1 pass", command: "bun test" } });
    expect(t.row("tests")).toMatchObject({ label: "Tests passed", state: "ready" });
    expect(t.read().claim_gap).toBeNull();
    await Bun.sleep(5);
    t.host.emit({ kind: "file_write", path: "src/notes.ts" });
    expect(t.row("tests")).toMatchObject({ state: "stale" });
    expect(t.read().claim_gap).toContain("before the last change");
    expect(t.row("saved")).toMatchObject({ state: "pending" });
    addCheckpoint(t.session.id, { id: "cp-1", label: "Saved", files: 1 });
    expect(t.row("saved")).toMatchObject({ label: "Saved in this session", state: "ready" });
    recordCodingEvent({ sessionId: t.session.id, personId: t.me.id, kind: "push", detail: { branch: "work" } });
    expect(t.row("pushed")).toMatchObject({ state: "ready" });
  });

  test("tasks carry their step counts, and the goal and counts come from the record", () => {
    const t = setup();
    acceptPlan(t.session.id, [{ text: "Find the sort", state: "running", about: "Locate it.", group: "Sorting" }, { text: "Run the tests", state: "pending" }], "acp_plan");
    t.host.emit({ kind: "command", command: "ls", exit_code: 0, duration_ms: 1 });
    const status = t.read();
    expect(status.tasks[0]).toMatchObject({ text: "Find the sort", state: "running", steps: 1, about: "Locate it.", group: "Sorting" });
    expect(status.own_progress).toEqual({ done: 0, total: 2 });
    expect(status.progress).toEqual({ done: 0, total: 2, stale: false });
    expect(status.task_counts).toEqual({ total: 2, done: 0, left: 2 });
  });

  test("state words: working, stopped, problem, finished, needs you", () => {
    const t = setup();
    const to = (state: "working" | "idle" | "failed" | "needs_you") => updateSession(t.session.id, { state });
    appendCodingMessage({ sessionId: t.session.id, personId: t.me.id, role: "user", parts: [{ type: "text", text: "sort it" }] });
    to("working");
    expect(t.read().state).toBe("working");
    to("idle");
    expect(t.read().state).toBe("finished");
    appendCodingMessage({ sessionId: t.session.id, personId: t.me.id, role: "agent", parts: [{ type: "stopped", reason: "denied" }] });
    expect(t.read().state).toBe("stopped");
    to("failed");
    expect(t.read()).toMatchObject({ state: "problem" });
    expect(t.read().line).toBeString();
    t.host.emit({ kind: "question", question: "Which order?", options: ["new", "old"] });
    expect(t.read()).toMatchObject({ state: "needs_you", needs_you: [{ line: "Which order?", action: "show" }] });
  });

  test("another person reads nothing", () => {
    const t = setup();
    expect(workStatus({ ...t.me, id: "person-nobody" }, { kind: "coding", id: t.session.id })).toBeNull();
  });

  test("the old status words are read from the one place", () => {
    for (const file of ["lib/codingHandoff.ts", "lib/coding/chatTool.ts"]) {
      const source = readFileSync(join(import.meta.dir, "../src", file), "utf8");
      expect(source).toContain('from "@/lib/workStatus/codingWords"');
      expect(source).not.toContain("The agent is working on it right now.");
    }
  });
});
