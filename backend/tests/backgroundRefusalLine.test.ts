import { expect, test } from "bun:test";
import { policyRefusalLine } from "@/lib/turnMachine/nodes/answer";

// A scheduled task asking for simple arithmetic was answered "I can't do that": the refused tool's line told the model to give up.
test("a refused tool on an unattended run still asks for an answer without it", () => {
  const line = policyRefusalLine("background_not_allowed");
  expect(line).toContain("Answer without it if you can");
  expect(line).toContain("Don't try it again");
});
