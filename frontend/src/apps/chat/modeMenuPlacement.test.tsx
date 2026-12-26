// Track F: the composer Mode list opens fully visible. The kit pill flips downward when the box sits near the top of a short window (ui-v0.5.1014).
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ComposerModePill } from "@maipai/ui/src/elements/composer-parts";

afterEach(cleanup);
const modes = ["Ask", "Picture", "Video", "Song"].map((label) => ({ id: label, label, icon: "message-circle" })) as never;

describe("the Mode menu", () => {
  test("the list opens downward with no room above, and the first row (Ask) is in it", () => {
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = () => ({ top: 60, bottom: 90, left: 0, right: 80, width: 80, height: 30, x: 0, y: 60, toJSON() {} }) as DOMRect;
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    const view = render(<ComposerModePill modes={modes} mode="Ask" onModeChange={() => {}} />);
    fireEvent.click(view.getByRole("button"));
    Element.prototype.getBoundingClientRect = original;
    const list = view.container.querySelector("[role=listbox]")!;
    expect(list.getAttribute("data-side")).toBe("bottom");
    expect(list.textContent).toContain("Ask");
  });
});
