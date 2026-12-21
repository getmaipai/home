import { expect, test } from "bun:test";
import { ruleChangeLine } from "@/lib/ruleChangeLine";

test("one plain sentence asking to stop asking", () => {
  expect(ruleChangeLine("turn off the lights", 20)).toBe("You said yes to \"turn off the lights\" 20 times without changing it. Do this without asking from now on?");
  expect(ruleChangeLine("  send the list  ", 25)).toBe("You said yes to \"send the list\" 25 times without changing it. Do this without asking from now on?");
  expect(ruleChangeLine("", 20)).toBeNull();
  expect(ruleChangeLine("x", 19)).toBeNull();
});
