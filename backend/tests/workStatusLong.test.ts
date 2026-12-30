// PREP-29 long lists and `about`: a page holds 50 rows, the counts and groups cover all of them.
import { afterEach, describe, expect, test } from "bun:test";
import { createConversation } from "@/lib/conversationHistory";
import { acceptPlan } from "@/lib/codingPlan";
import { createCodingSession, getCodingSession } from "@/lib/codingSessions";
import { createProject, saveProject } from "@/lib/projects/store";
import { workStatus } from "@/lib/workStatus";
import { pageTasks } from "@/lib/workStatus/page";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

describe("long task lists", () => {
  test("500 tasks: one page of rows, exact counts and groups, Show more reaches the end", () => {
    rig = startRig();
    const me = owner();
    const chat = createConversation(me);
    if (!chat.ok) throw new Error(chat.error);
    const id = chat.value.id;
    for (let n = 0; n < 500; n++) {
      const project = createProject({
        type: "adhoc", title: `Book ${n}`,
        plan: { steps: [{ id: "write", kind: "text", needs: [], params: { role: "chat", promptTemplate: "Write it", inputs: [] } }], ceilings: { maxWallSeconds: 60, maxGeneratorJobs: 1 } },
        provenance: { person: me.id, conversationId: id, turnId: "turn-marlow1", companion_id: null, planSource: "package" },
      });
      if (n < 300) saveProject({ ...project, state: "done", steps: [{ ...project.steps[0]!, state: "done" }] });
    }
    const first = workStatus(me, { kind: "chat", id })!;
    expect(first.tasks).toHaveLength(50);
    expect(first.task_counts).toEqual({ total: 500, done: 300, left: 200 });
    expect(first.next_task_offset).toBe(50);
    const last = workStatus(me, { kind: "chat", id }, { filter: "left", offset: 150 })!;
    expect([last.tasks.length, last.next_task_offset, last.task_counts!.total]).toEqual([50, null, 500]);
    const grouped = pageTasks(Array.from({ length: 500 }, (_, n) => ({ id: `t${n}`, text: "x", state: n % 2 ? "done" as const : "pending" as const, steps: 0, helper: null, group: n < 100 ? "First" : "Rest" })));
    expect(grouped.groups).toEqual([{ name: "First", done: 50, total: 100 }, { name: "Rest", done: 200, total: 400 }]);
  }, 120_000);

  test("a plan keeps 500 items; one without `about` is accepted, a secret in one is redacted", () => {
    rig = startRig();
    const me = owner();
    const session = createCodingSession(me, input({ mode: "ask" }));
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const entries = Array.from({ length: 500 }, (_, n) => ({ text: `Step ${n}`, state: "pending" as const }));
    acceptPlan(session.id, [{ text: "Log in", state: "pending", about: `Uses ${secret} to sign in.`, group: "Setup" }, ...entries.slice(1)], "acp_plan");
    const plan = getCodingSession(me, session.id)!.plan!;
    expect(plan.items).toHaveLength(500);
    expect(plan.items[0]!.about).toBeString();
    expect(plan.items[0]!.about).not.toContain(secret);
    expect(plan.items[1]!.about).toBeUndefined();
  });
});
