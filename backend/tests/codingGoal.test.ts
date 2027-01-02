// PREP-31 slice 8: a coding session's goal line: the first message's first line at once, then the hub model's label through the gate, else the clip stays.
import { afterEach, describe, expect, test } from "bun:test";
import { goalLabelsSettled, noteGoal, setGoalLabelModel } from "@/lib/codingGoal";
import { acceptPlan } from "@/lib/codingPlan";
import { createCodingSession, getCodingSession, renameSession } from "@/lib/codingSessions";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => { setGoalLabelModel(null); rig?.restore(); });

const MESSAGE = "please make the notes list sort newest first\nand keep the pinned one on top";
function setup() {
  rig = startRig();
  const me = owner();
  const session = createCodingSession(me, input({ mode: "ask" }));
  const goal = () => getCodingSession(me, session.id)!.goal;
  return { me, session, goal };
}

describe("the coding goal line", () => {
  test("the label replaces the clip", async () => {
    const t = setup();
    let asked = "";
    let release = (): void => undefined;
    setGoalLabelModel(async (messages) => { asked = messages[1]!.content; await new Promise<void>((r) => { release = r; }); return { ok: true, text: "Sort notes newest first\nThe notes list will show the newest note at the top." }; });
    noteGoal(t.session.id, t.me.id, MESSAGE);
    expect(t.goal()).toMatchObject({ text: "please make the notes list sort newest first", source: "first_message" });
    release();
    await goalLabelsSettled();
    expect(asked).toContain("keep the pinned one on top");
    expect(t.goal()).toMatchObject({ text: "Sort notes newest first", source: "generated", about: "The notes list will show the newest note at the top." });
  });

  test("the label also names a session still called after its first line", async () => {
    const t = setup();
    const line = MESSAGE.split("\n")[0]!;
    renameSession(t.me, t.session.id, line);
    setGoalLabelModel(async () => ({ ok: true, text: "Sort notes newest first" }));
    noteGoal(t.session.id, t.me.id, MESSAGE);
    await goalLabelsSettled();
    expect(getCodingSession(t.me, t.session.id)!.title).toBe("Sort notes newest first");
  });

  test("a name the person chose is kept", async () => {
    const t = setup();
    renameSession(t.me, t.session.id, "My notes work");
    setGoalLabelModel(async () => ({ ok: true, text: "Sort notes newest first" }));
    noteGoal(t.session.id, t.me.id, MESSAGE);
    await goalLabelsSettled();
    expect(getCodingSession(t.me, t.session.id)!.title).toBe("My notes work");
  });

  test("with the engine down the clip stays", async () => {
    const t = setup();
    setGoalLabelModel(async () => ({ ok: false, unavailable: true, failureKind: "not_configured", error: "down" }));
    noteGoal(t.session.id, t.me.id, MESSAGE);
    await goalLabelsSettled();
    expect(t.goal()).toMatchObject({ text: "please make the notes list sort newest first", source: "first_message" });
  });

  test("a later message changes the goal only when it replaces the whole plan", async () => {
    const t = setup();
    setGoalLabelModel(async () => ({ ok: false, unavailable: true, failureKind: "not_configured", error: "down" }));
    noteGoal(t.session.id, t.me.id, MESSAGE);
    acceptPlan(t.session.id, [{ text: "Find the sort", state: "pending" }], "acp_plan");
    await Bun.sleep(5);
    appendCodingMessage({ sessionId: t.session.id, personId: t.me.id, role: "user", parts: [{ type: "text", text: "add a search box instead" }] });
    noteGoal(t.session.id, t.me.id, "add a search box instead");
    expect(t.goal()!.text).toBe("please make the notes list sort newest first");
    acceptPlan(t.session.id, [{ text: "Add the search box", state: "pending" }], "acp_plan");
    await goalLabelsSettled();
    expect(t.goal()).toMatchObject({ text: "add a search box instead", source: "first_message" });
  });

  test("a credential in the message is never in the goal or sent to the model", async () => {
    const t = setup();
    const token = ["maipai", "A1b2C3d4E5f6", "G7h8J9k0L1m2N3p4Q5r6"].join("_");
    let asked = "";
    setGoalLabelModel(async (messages) => { asked = messages[1]!.content; return { ok: true, text: `Use ${token}` }; });
    noteGoal(t.session.id, t.me.id, `deploy with ${token}`);
    await goalLabelsSettled();
    expect(asked).not.toContain(token);
    expect(t.goal()!.text).not.toContain(token);
  });
});
