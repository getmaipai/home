// PREP-29: the coding plan record, its clearing when nothing runs, and the steps listed under each task.
import { afterEach, describe, expect, test } from "bun:test";
import { createTurnHost } from "@/lib/codingBridge";
import { acceptPlan } from "@/lib/codingPlan";
import { createCodingSession, getCodingSession, settleSessionsAtStartup, updateSession } from "@/lib/codingSessions";
import { codingSteps, OTHER_WORK } from "@/lib/workStatus/codingSteps";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

function setup() {
  rig = startRig();
  const me = owner();
  const session = createCodingSession(me, input({ mode: "ask" }));
  const plan = () => getCodingSession(me, session.id)!.plan!;
  const host = createTurnHost({ sessionId: session.id, personId: me.id, signal: new AbortController().signal });
  return { me, session, plan, host };
}
const three = (second: "pending" | "running" | "done" = "pending") => [
  { text: "Find the sort", state: "done" as const },
  { text: "Sort newest first", state: second },
  { text: "Run the tests", state: "pending" as const },
];

describe("the coding plan record", () => {
  test("3 items, then a rewrite with one done: same ids, rev 2", () => {
    const t = setup();
    acceptPlan(t.session.id, three(), "acp_plan");
    const first = t.plan();
    expect([first.rev, first.items.length]).toEqual([1, 3]);
    acceptPlan(t.session.id, three("done"), "acp_plan");
    const second = t.plan();
    expect(second.rev).toBe(2);
    expect(second.items.map((item) => item.id)).toEqual(first.items.map((item) => item.id));
    expect(second.items[1]).toMatchObject({ state: "done", set_by: "agent" });
    expect(second.items[1]!.ended_at).toBeString();
  });

  test("the bridge writes the record from either plan path", () => {
    const t = setup();
    t.host.emit({ kind: "plan", items: [{ text: "Find the sort", done: false }] });
    expect(t.plan()).toMatchObject({ rev: 1, source: "todo_tool" });
    t.host.stream!({ kind: "plan_update", detail: { entries: [{ text: "Find the sort", status: "in_progress" }] } });
    expect(t.plan()).toMatchObject({ rev: 2, source: "acp_plan", items: [{ state: "running" }] });
  });

  test("stop mid-task, then a restart: nothing is running", () => {
    const t = setup();
    updateSession(t.session.id, { state: "working" });
    acceptPlan(t.session.id, three("running"), "acp_plan");
    updateSession(t.session.id, { state: "idle" });
    expect(t.plan().items[1]).toMatchObject({ state: "pending", set_by: "hub" });
    updateSession(t.session.id, { state: "working" });
    acceptPlan(t.session.id, three("running"), "acp_plan");
    settleSessionsAtStartup();
    expect(t.plan().items.some((item) => item.state === "running")).toBe(false);
  });

  test("two commands under task 2 list there; one with no task is under Other work", () => {
    const t = setup();
    const ran = (command: string) => t.host.emit({ kind: "command", command, exit_code: 0, duration_ms: 5, output: "ok" });
    ran("ls");
    acceptPlan(t.session.id, three("running"), "acp_plan");
    ran("bun test a");
    ran("bun test b");
    const second = t.plan().items[1]!.id;
    expect(codingSteps(t.me, t.session.id, second)!.map((step) => step.label)).toEqual(["Ran bun test a", "Ran bun test b"]);
    expect(codingSteps(t.me, t.session.id, OTHER_WORK)!.map((step) => step.label)).toEqual(["Ran ls"]);
  });
});
