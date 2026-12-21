import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ToolGroup } from "@maipai/ui/src/elements/tool-group";
import { toolsUsedLineItems } from "@/apps/chat/chatThreadSlots";

afterEach(cleanup);

test("names tools in a quiet line and opens a failed tool with next steps", () => {
  const view = render(<ToolGroup variant="summary" tools={toolsUsedLineItems([
    { callId: "private-1", packageId: "websearch", state: "ok" },
    { callId: "private-2", packageId: "weather", state: "error", failureKind: "timeout" },
  ])} />);
  expect(view.getByText("Search")).toBeTruthy();
  expect(view.getByRole("button", { name: "Weather" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Weather" }));
  expect(view.getByRole("status").textContent).toMatch(/try the request again/i);
  expect(view.container.textContent).not.toContain("private-2");
});

test("renders no line when there are no tools", () => {
  const view = render(<ToolGroup variant="summary" tools={toolsUsedLineItems([])} />);
  expect(view.container.firstChild).toBeNull();
});
