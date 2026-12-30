// I11 (something-happened level): a failed command is said in an error line with an icon that names it, not a small red x; so is "agent stopped".
// PREP-23: the line is the kit's ErrorState, as chat says a failure (it was a red StatusCard).
import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { toolBurstNode, agentStoppedNode } from "@/apps/code/codeThreadParts";

afterEach(cleanup);

test("a failed command is an error line with an icon and the failed command named", () => {
  const { container } = render(<>{toolBurstNode([{ name: "command", summary: "bun test", failed: true }])}</>);
  const card = container.querySelector("[data-slot='error-state']");
  expect(card).not.toBeNull();
  expect(card!.querySelector("svg")).not.toBeNull();
  expect(card!.textContent).toContain("bun test");
  expect(container.querySelector("[data-slot='tool-group-burst']")).not.toBeNull();
});

test("a run with no failure stays the quiet one-line burst", () => {
  const { container } = render(<>{toolBurstNode([{ name: "command", summary: "ls" }])}</>);
  expect(container.querySelector("[data-slot='error-state']")).toBeNull();
});

test("the agent-stopped line has its icon", () => {
  const { container } = render(<>{agentStoppedNode("Out of time", undefined)}</>);
  const card = container.querySelector("[data-slot='error-state']");
  expect(card!.querySelector("svg")).not.toBeNull();
  expect(card!.textContent).toContain("Out of time");
});
