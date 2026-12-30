// A coding chat's rows are drawn like chat's: the working line, the quiet step rows, the failure lines and the greeting.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { agentStoppedNode, codeStepRow, CodeWelcome, runningNode, toolBurstNode } from "./codeThreadParts";

afterEach(cleanup);

describe("coding rows look like chat's", () => {
  test("the working line has chat's accent ring and is announced once", () => {
    const { container } = render(<>{runningNode("Reading files")}</>);
    const line = container.querySelector("[data-slot=running-line]")!;
    expect(line.getAttribute("data-tone")).toBe("accent");
    expect(line.querySelector(".sr-only")?.textContent).toBe("Working…");
    expect(container.querySelector("[data-slot=running-line-word]")?.getAttribute("aria-hidden")).toBe("true");
  });
  test("a read step is one quiet row with the path as written", () => {
    const { container } = render(<>{codeStepRow("read", "src/notes/sort_notes.ts")}</>);
    expect(container.querySelector("[data-slot=tool-fallback-trigger]")?.getAttribute("data-variant")).toBe("row");
    expect(container.textContent).toBe("src/notes/sort_notes.ts");
    expect(container.querySelector("button")).toBeNull();
  });
  test("a step with more to read opens", () => {
    const { container } = render(<>{codeStepRow("compaction", "Conversation compacted", <p>kept</p>)}</>);
    expect(container.querySelector("button[data-variant=row]")).not.toBeNull();
  });
  test("a failed command and a stopped agent are the kit's error line, not a red card", () => {
    const failed = render(<>{toolBurstNode([{ name: "command", summary: "bun test notes", failed: true }])}</>).container;
    expect(failed.querySelector("[data-slot=error-state]")?.textContent).toContain("A command failed");
    expect(failed.querySelector("[data-slot=status-card]")).toBeNull();
    cleanup();
    let resumed = 0;
    const stopped = render(<>{agentStoppedNode("The hub restarted.", { label: "Resume", onSelect: () => { resumed += 1; } })}</>);
    expect(stopped.container.querySelector("[data-slot=error-state]")?.textContent).toContain("The agent stopped");
    stopped.getByRole("button", { name: /Resume/ }).click();
    expect(resumed).toBe(1);
  });
  test("an empty coding thread greets the person by name and says what to do", () => {
    const { container } = render(<CodeWelcome name="Sage" hour={9} pick={0} />);
    expect(container.querySelector("[data-slot=empty-state-greeting]")?.textContent).toContain("Sage");
    expect(container.textContent).toContain("Tell the agent what to do.");
  });
});
