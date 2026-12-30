// PREP-31 slice 10: helpers: counts summed at read, a helper's question on its parent, and the task a helper was given.
import { afterEach, describe, expect, test } from "bun:test";
import { createTurnHost } from "@/lib/codingBridge";
import { acceptPlan, assignPlanItem } from "@/lib/codingPlan";
import { createCodingSession, getSessionRow } from "@/lib/codingSessions";
import { replaceCodingMessageParts, listCodingMessages } from "@/lib/codingTranscript";
import { workStatus } from "@/lib/workStatus";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());

function setup(helpers: number) {
  rig = startRig();
  const me = owner();
  const parent = createCodingSession(me, input({ mode: "ask" }));
  const kids = Array.from({ length: helpers }, (_, i) => createCodingSession(me, input({ mode: "ask", title: `Helper ${i + 1}` }), { parent: { session_id: parent.id, kind: "delegate" } }));
  const read = () => workStatus(me, { kind: "coding", id: parent.id })!;
  const hostOf = (id: string) => createTurnHost({ sessionId: id, personId: me.id, signal: new AbortController().signal });
  return { me, parent, kids, read, hostOf };
}
const items = (done: number, total: number) => Array.from({ length: total }, (_, i) => ({ text: `Step ${i + 1}`, state: i < done ? ("done" as const) : ("pending" as const) }));

describe("helpers on the parent's progress", () => {
  test("four helpers change at once and the sum matches", () => {
    const t = setup(4);
    acceptPlan(t.parent.id, items(1, 3), "acp_plan");
    t.kids.forEach((kid, i) => { if (i < 3) acceptPlan(kid.id, items(i + 1, 4), "acp_plan"); });
    const status = t.read();
    expect(status.own_progress).toEqual({ done: 1, total: 3 });
    expect(status.progress).toEqual({ done: 1 + 6, total: 3 + 12, stale: false });
    expect(status.helpers.map((h) => [h.title, h.progress])).toEqual([["Helper 1", { done: 1, total: 4, stale: false }], ["Helper 2", { done: 2, total: 4, stale: false }], ["Helper 3", { done: 3, total: 4, stale: false }], ["Helper 4", null]]);
  });

  test("a helper's plan counts even when the parent has none", () => {
    const t = setup(1);
    acceptPlan(t.kids[0]!.id, items(2, 2), "acp_plan");
    expect(t.read()).toMatchObject({ own_progress: null, progress: { done: 2, total: 2 } });
  });

  test("a helper's question lights the parent's needs_you, and answering it clears it", () => {
    const t = setup(1);
    const kid = t.kids[0]!;
    t.hostOf(kid.id).emit({ kind: "question", question: "Which order?", options: ["new", "old"] });
    expect(getSessionRow(t.me.id, kid.id)!.state).toBe("needs_you");
    expect(t.read()).toMatchObject({ state: "needs_you", needs_you: [{ line: "Which order?", ref: { kind: "coding", id: kid.id }, action: "open" }] });
    const message = listCodingMessages(t.me.id, kid.id).find((m) => m.parts.some((p) => p.type === "question"))!;
    replaceCodingMessageParts(t.me.id, message.id, message.parts.map((p) => (p.type === "question" ? { ...p, answered: "new" } : p)));
    expect(t.read().needs_you).toEqual([]);
  });

  test("a task handed to a helper shows it, keeps its own state, and survives a plan rewrite", () => {
    const t = setup(1);
    acceptPlan(t.parent.id, items(0, 2), "acp_plan");
    const first = t.read().tasks[0]!;
    assignPlanItem(t.parent.id, first.id, t.kids[0]!.id);
    acceptPlan(t.parent.id, items(0, 2), "acp_plan");
    expect(t.read().tasks[0]).toMatchObject({ state: "pending", helper: { kind: "coding", id: t.kids[0]!.id } });
    expect(t.read().tasks[1]!.helper).toBeNull();
  });
});
