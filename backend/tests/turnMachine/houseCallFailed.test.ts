// SHB-23: seen on the live hub. The house tool failed (found_nothing) and the reply said the light was now off, because a failed
// call was dropped as a "missed lookup" and the model was told to answer from what it knows.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { houseCallFailed, houseFailedInstruction, lookupMissedInstruction } from "@/lib/turnMachine/nodes/lookupFallback";
import type { ToolExecutionOutcome } from "@/lib/turnMachine/contract";

const outcome = (overrides: Partial<ToolExecutionOutcome>): ToolExecutionOutcome => ({ callId: "c", packageId: "house", status: "failed", via: "tool_call", ...overrides });

describe("SHB-23: a failed smart home call is never answered from memory", () => {
  test("only a failed house call counts", () => {
    expect(houseCallFailed(outcome({ errorCode: "house_tool", failureKind: "found_nothing" }))).toBe(true);
    expect(houseCallFailed(outcome({ status: "succeeded" }))).toBe(false);
    expect(houseCallFailed(outcome({ status: "rejected" }))).toBe(false);
    expect(houseCallFailed(outcome({ packageId: "websearch" }))).toBe(false);
  });
  test("the instruction says nothing changed, carries the tool's reason, and forbids a claim or a guessed state", () => {
    const written = houseFailedInstruction("written", "I could not find a visible device matching that area or name.");
    expect(written).toContain("nothing in the house was read or changed");
    expect(written).toContain("I could not find a visible device matching that area or name.");
    expect(written).toContain("Never say or imply that anything was turned on, turned off");
    expect(written).toContain("do not guess the state of any device");
    expect(written).not.toContain("from what you know");
    expect(houseFailedInstruction("spoken", undefined)).toContain("in one sentence");
    expect(houseFailedInstruction("spoken", " ")).not.toContain("The reason given");
  });
  test("it is a different instruction from the missed lookup one, which asks for an answer from memory", () => {
    expect(lookupMissedInstruction("written", "turn off the upstairs hallway light", ["found_nothing"])).not.toBe(houseFailedInstruction("written", undefined));
  });
  test("the answering round picks it before the missed lookup instruction", () => {
    const source = readFileSync(join(import.meta.dir, "../../src/lib/turnMachine/nodes/model.ts"), "utf8");
    const house = source.indexOf("missed.some(houseCallFailed)");
    const lookup = source.indexOf("lookupMissedInstruction(promptSurfaceClass, input.utterance, missedKinds)");
    expect(house).toBeGreaterThan(0);
    expect(house).toBeLessThan(lookup);
  });
});
