import { expect, test } from "bun:test";
import { markedMode } from "./composerPick";

test("a remembered Full access pick is never marked on another session", () => {
  for (const mode of ["measure_first", "unattended"]) expect(markedMode(mode, "full_access")).toBe("ask");
  expect(markedMode("ask", "full_access")).toBe("ask");
  expect(markedMode("full_access", "ask")).toBe("full_access");
  expect(markedMode("measure_first", "plan")).toBe("plan");
});
