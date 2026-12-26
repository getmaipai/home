import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { AuthorMark } from "@/apps/code/codeThreadParts";

afterEach(() => cleanup());

const mark = (author: string, agentKind?: string) => render(<AuthorMark author={author} companionName="Clover" agentName="Local coder" {...(agentKind ? { agentKind } : {})} />).container;

test("an agent reply carries a worker icon beside its name, in the same header layout as a companion", () => {
  for (const kind of ["local", "claude_code", "claude_helper", "codex"]) {
    const agent = mark("agent", kind);
    expect(agent.querySelector("[data-slot='code-author-icon'] svg")).toBeTruthy();
    expect(agent.textContent).toContain("Local coder");
    cleanup();
  }
  const companion = mark("companion:clover");
  const agent = mark("agent", "local");
  expect(companion.querySelector("[data-slot='code-author']")?.children.length).toBe(agent.querySelector("[data-slot='code-author']")?.children.length);
});

test("an agent of an unknown kind still gets the plain code icon", () => {
  expect(mark("agent").querySelector("[data-slot='code-author-icon'] svg")).toBeTruthy();
});
