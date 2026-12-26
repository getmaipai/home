import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { SidebarUsage } from "@/shell/sidebar/SidebarUsage";

afterEach(cleanup);

const rowFor = (container: HTMLElement, name: string) => Array.from(container.querySelectorAll('[data-slot="sidebar-usage-row"]')).find((r) => r.firstElementChild!.textContent === name)!;
const figureOf = (row: Element) => row.lastElementChild!.textContent;

test("coding on: one compact line per worker, name and percent with its window", () => {
  const view = render(<SidebarUsage codingOn />);
  expect(view.container.querySelectorAll('[data-slot="sidebar-usage-row"]').length).toBe(2);
  expect(figureOf(rowFor(view.container, "Claude Code"))).toBe("23% weekly");
  expect(figureOf(rowFor(view.container, "Codex"))).toBe("41% 5 hour");
  expect(view.container.textContent).not.toContain("Local coder");
});

test("Claude Code never shows a 5 hour meter", () => {
  const view = render(<SidebarUsage codingOn />);
  expect(rowFor(view.container, "Claude Code").textContent).not.toContain("5 hour");
});

test("the reset time lives in the title, not in a second line of text", () => {
  const view = render(<SidebarUsage codingOn />);
  const row = rowFor(view.container, "Claude Code");
  expect(row.getAttribute("title")).toContain("Resets on Monday");
  expect(row.textContent).not.toContain("Resets");
  expect(Array.from(row.children).map((c) => c.tagName)).toEqual(["SPAN", "DIV", "SPAN"]);
});

test("caption size, and a worker's name is never cut", () => {
  const view = render(<SidebarUsage codingOn />);
  const block = view.container.querySelector('[data-slot="sidebar-usage"]')!;
  expect(block.className).toContain("text-supporting");
  expect(block.className).not.toContain("text-caption");
  for (const name of ["Claude Code", "Codex"]) {
    const label = rowFor(view.container, name).firstElementChild!;
    expect(label.className).not.toContain("truncate");
    expect(label.className).toContain("whitespace-nowrap");
  }
});

test("coding off: no usage block", () => {
  const view = render(<SidebarUsage codingOn={false} />);
  expect(view.container.querySelector('[data-slot="sidebar-usage"]')).toBeNull();
});
