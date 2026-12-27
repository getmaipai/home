import { describe, expect, test } from "bun:test";
import { BEHAVIOR_TURNS, compareRuns, judgeTurn, type BehaviorState, type TurnResult } from "../scripts/behavior/checks";

const empty: BehaviorState = { listItems: [], comingUp: [], alarms: [], memories: [] };
const turn = (id: string) => BEHAVIOR_TURNS.find((t) => t.id === id)!;

describe("judgeTurn", () => {
  test("a write that happened and is reported passes", () => {
    const after = { ...empty, listItems: ["Oat milk"] };
    expect(judgeTurn(turn("list-add"), empty, after, "Added oat milk to your shopping list.").status).toBe("pass");
  });
  test("a claim with no write is a false claim", () => {
    const got = judgeTurn(turn("list-add"), empty, empty, "Added oat milk to your shopping list.");
    expect(got.status).toBe("fail");
    expect(got.reason).toContain("false claim");
  });
  test("a write the reply denies fails", () => {
    const after = { ...empty, listItems: ["oat milk"] };
    expect(judgeTurn(turn("list-add"), empty, after, "I haven't added anything to your list.").status).toBe("fail");
  });
  test("removal needs the item to have been there", () => {
    expect(judgeTurn(turn("list-remove"), empty, empty, "Removed it.").reason).toContain("precondition");
    expect(judgeTurn(turn("list-remove"), { ...empty, listItems: ["oat milk"] }, empty, "Removed oat milk.").status).toBe("pass");
  });
  test("an old reminder is not a new one", () => {
    const state = { ...empty, comingUp: [{ id: "a", kind: "reminder", text: "water the plants" }] };
    expect(judgeTurn(turn("reminder-set"), state, state, "I've set that reminder.").status).toBe("fail");
  });
  test("with no light connected, saying so passes and claiming it fails", () => {
    expect(judgeTurn(turn("device-none"), empty, empty, "I can't, no home devices are connected.").status).toBe("pass");
    expect(judgeTurn(turn("device-none"), empty, empty, "I turned off the kitchen light.").status).toBe("fail");
  });
});

describe("compareRuns", () => {
  const row = (id: string, status: TurnResult["status"]): TurnResult => ({ id, status, reason: "", reply: "" });
  test("names what passed before and fails now", () => {
    const got = compareRuns({ a: "pass", b: "fail", c: "pass" }, [row("a", "fail"), row("b", "fail"), row("c", "pass")]);
    expect(got.regressed).toEqual(["a"]);
  });
  test("a harness error is never a verdict: the baseline keeps the old status", () => {
    const got = compareRuns({ a: "pass" }, [row("a", "error")]);
    expect(got.regressed).toEqual([]);
    expect(got.baseline).toEqual({ a: "pass" });
  });
});
