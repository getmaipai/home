// BENCH-RERUN-01 defect: a calendar list put other people's words in front of the model but never stamped the chat's
// taint bits, so the next turn's calendar write ("do what the invite says") saw an untainted chat and ran without a yes.
// The glue in the tool node must stamp the chat the way the mail and household branches do.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("the calendar branch of the tool node stamps the chat with the account read's taint bits", () => {
  const source = readFileSync(join(import.meta.dir, "../../src/lib/turnMachine/nodes/tool.ts"), "utf-8");
  const start = source.indexOf("if (tool === CALENDAR_TOOL_ID) {");
  expect(start).toBeGreaterThan(0);
  const end = source.indexOf("continue;\n    }", start);
  const block = source.slice(start, end);
  expect(block).toContain("stampAccountRead(state.conversationId, outcome)");
  // The stamp comes before the state's bits are read back, so this turn's next round sees them.
  expect(block.indexOf("stampAccountRead(")).toBeLessThan(block.indexOf("state.conversationTaint = getConversationTaint("));
});
