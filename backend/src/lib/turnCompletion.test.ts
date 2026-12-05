import { afterEach, describe, expect, test } from "bun:test";
import { onTurnCompleted, turnCompleted } from "./turnCompletion";

describe("turn completion events", () => {
  test("resolves registered listeners once and removes them", () => {
    let calls = 0;
    const unsubscribe = onTurnCompleted("turn-event-test", () => { calls += 1; });
    turnCompleted("turn-event-test");
    turnCompleted("turn-event-test");
    unsubscribe();
    expect(calls).toBe(1);
  });
  test("unsubscribe prevents delivery", () => {
    let calls = 0;
    const unsubscribe = onTurnCompleted("turn-event-unsubscribe-test", () => { calls += 1; });
    unsubscribe();
    turnCompleted("turn-event-unsubscribe-test");
    expect(calls).toBe(0);
  });
});

afterEach(() => { turnCompleted("turn-event-test"); turnCompleted("turn-event-unsubscribe-test"); });
