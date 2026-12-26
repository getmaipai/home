import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { SidebarUsage } from "@/shell/sidebar/SidebarUsage";

afterEach(cleanup);

test("coding on: each meter says what it measures and when it resets, not a bare percent", () => {
  const view = render(<SidebarUsage codingOn />);
  expect(view.container.textContent).toContain("41% of the 5 hour limit used. Resets in 2 h 10 min");
  expect(view.container.textContent).toContain("18% of the weekly limit used");
  expect(view.container.textContent).not.toContain("Local coder");
});

test("coding off: no usage block", () => {
  const view = render(<SidebarUsage codingOn={false} />);
  expect(view.container.querySelector('[data-slot="sidebar-usage"]')).toBeNull();
});
