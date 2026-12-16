// A turn whose model calls the engine refused says so, not only that the agent quit.
import { expect, test } from "bun:test";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { modelTrouble, noteModelCall } from "@/lib/codingModelTrouble";

test("a refused model call is remembered for the session and reads as a sentence with a next step", () => {
  noteModelCall("csess-a", 401);
  expect(modelTrouble("csess-a")).toBe("model_refused");
  expect(codingFailureLine(modelTrouble("csess-a"))).toContain("refused");
  expect(codingFailureLine("model_refused")).toContain("admin");
  expect(modelTrouble("csess-b")).toBeUndefined();
});

test("a later success clears it, and a server error reads as a failure", () => {
  noteModelCall("csess-c", 502);
  expect(codingFailureLine(modelTrouble("csess-c"))).toContain("failed");
  noteModelCall("csess-c", 200);
  expect(modelTrouble("csess-c")).toBeUndefined();
});
