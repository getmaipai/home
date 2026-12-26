// I11 (something-happened level): a failed command reads as a red card with an icon, not a small red x; the "agent stopped" card has its icon.
import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { toolBurstNode, agentStoppedNode } from "@/apps/code/codeThreadParts";

afterEach(cleanup);

test("a failed command is a problem card with an icon and the failed command named", () => {
  const { container } = render(<>{toolBurstNode([{ name: "command", summary: "bun test", failed: true }])}</>);
  const card = container.querySelector("[data-status-kind='problem']");
  expect(card).not.toBeNull();
  expect(card!.querySelector("svg")).not.toBeNull();
  expect(card!.textContent).toContain("bun test");
  expect(container.querySelector("[data-slot='tool-group-burst']")).not.toBeNull();
});

test("a run with no failure stays the quiet one-line burst", () => {
  const { container } = render(<>{toolBurstNode([{ name: "command", summary: "ls" }])}</>);
  expect(container.querySelector("[data-status-kind]")).toBeNull();
});

test("the agent-stopped card has its icon", () => {
  const { container } = render(<>{agentStoppedNode("Out of time", undefined)}</>);
  const card = container.querySelector("[data-status-kind='problem']");
  expect(card!.querySelector("svg")).not.toBeNull();
  expect(card!.textContent).toContain("Out of time");
});
