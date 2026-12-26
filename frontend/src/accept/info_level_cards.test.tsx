// I11 information level: queued rows, the companion note and "Send to agent" are real card surfaces; the status word carries a level dot.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { QueuedChips } from "@/shell/QueuedChips";
import { CompanionPicture, PrivacyLine } from "@/apps/code/codeThreadParts";
import { StatusLevelDot } from "@/apps/code/codeThreadParts";

afterEach(cleanup);
const queued = [{ id: "a", text: "one" }, { id: "b", text: "two" }, { id: "c", text: "three" }];

describe("information level", () => {
  test("each queued row is a card with a visible border, and Send now is an outline button", () => {
    const { container, getAllByRole } = render(<QueuedChips queued={queued} onCancel={() => undefined} onSendNow={() => undefined} onEdit={() => undefined} />);
    const rows = Array.from(container.querySelectorAll("li"));
    expect(rows).toHaveLength(3);
    for (const row of rows) { expect(row.className).toContain("border-border"); expect(row.className).toContain("bg-card"); expect(row.className).not.toContain("bg-foreground/"); }
    const sendNow = getAllByRole("button").filter((b) => b.textContent === "Send now");
    expect(sendNow.length).toBe(3);
    for (const b of sendNow) expect(b.getAttribute("data-variant")).toBe("outline");
  });
  test("Send to agent is an outline button and the companion note sits in a card", () => {
    const { getByText, container } = render(<CompanionPicture src="/a.webp" alt="a" />);
    expect(getByText("Send to agent").closest("button")?.getAttribute("data-variant")).toBe("outline");
    const note = container.querySelector("[data-slot='code-companion-note']");
    expect(note?.className).toContain("border-border");
    expect(note?.className).toContain("bg-card");
    expect(note?.textContent).toContain("Made by your companion");
    void PrivacyLine;
  });
  test("the status word carries a level dot: attention, trouble, calm", () => {
    const dot = (state: string) => render(<StatusLevelDot state={state} />).container.querySelector("[data-slot='status-dot']");
    expect(dot("needs_you")?.className).toContain("bg-status-warning");
    cleanup();
    expect(dot("failed")?.className).toContain("bg-destructive");
    cleanup();
    expect(dot("idle")?.className).toContain("bg-status-ok");
  });
});
