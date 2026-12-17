// PERCEPT-26: with a video attached, the tool that looks at it survives a full tool set.
import { expect, test } from "bun:test";
import { withVideoLooker } from "@/lib/turnMachine/toolGates";

test("a full set swaps one tool for the looker and never passes the cap", () => {
  expect(withVideoLooker(["math", "make_film", "timer"], 3)).toEqual(["math", "timer", "identify_thing"]);
  expect(withVideoLooker(["math", "timer"], 2)).toEqual(["math", "identify_thing"]);
  expect(withVideoLooker(["math"], 3)).toEqual(["math", "identify_thing"]);
  expect(withVideoLooker(["identify_thing"], 1)).toEqual(["identify_thing"]);
});
