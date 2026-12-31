import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { act } from "@testing-library/react";
import { SidebarUsage } from "@/shell/sidebar/SidebarUsage";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

/** The hub's answers (each outside worker's options route carries its limit windows); nothing else draws a meter. */
const limits = (windows: { window: string; label: string; used_percent: number }[]) => ({ state: "ready", line: null, models: [], efforts: [], current: { model: null, effort: null }, limits: { windows, exhausted: false } });
async function renderUsage(codingOn: boolean, reported = true) {
  const view = renderWithQueryClient(<SidebarUsage codingOn={codingOn} />);
  if (reported) await act(async () => {
    view.queryClient.setQueryData(["code-worker-options", "claude-code"], limits([{ window: "weekly", label: "Weekly limit", used_percent: 23 }]));
    view.queryClient.setQueryData(["code-worker-options", "codex"], limits([{ window: "5 hour", label: "5-hour window", used_percent: 41 }, { window: "weekly", label: "Weekly limit", used_percent: 18 }]));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return view;
}

const rowFor = (container: HTMLElement, name: string) => Array.from(container.querySelectorAll('[data-slot="sidebar-usage-row"]')).find((r) => r.firstElementChild!.textContent === name)!;
const figureOf = (row: Element) => row.lastElementChild!.textContent;

test("coding on: one compact line per worker, name and percent with its window", async () => {
  const view = await renderUsage(true);
  expect(view.container.querySelectorAll('[data-slot="sidebar-usage-row"]').length).toBe(2);
  expect(figureOf(rowFor(view.container, "Claude Code"))).toBe("23% weekly");
  expect(figureOf(rowFor(view.container, "Codex"))).toBe("41% 5 hour");
  expect(view.container.textContent).not.toContain("Local coder");
});

test("Claude Code never shows a 5 hour meter", async () => {
  const view = await renderUsage(true);
  expect(rowFor(view.container, "Claude Code").textContent).not.toContain("5 hour");
});

test("the row stays one line: the reset time is in the panel it opens, not in a second line of text", async () => {
  const view = await renderUsage(true);
  const row = rowFor(view.container, "Claude Code");
  expect(Array.from(row.children).map((c) => c.tagName)).toEqual(["SPAN", "DIV", "SPAN"]);
});

test("caption size, and a worker's name is never cut", async () => {
  const view = await renderUsage(true);
  const block = view.container.querySelector('[data-slot="sidebar-usage"]')!;
  expect(block.className).toContain("text-supporting");
  expect(block.className).not.toContain("text-caption");
  for (const name of ["Claude Code", "Codex"]) {
    const label = rowFor(view.container, name).firstElementChild!;
    expect(label.className).not.toContain("truncate");
    expect(label.className).toContain("whitespace-nowrap");
  }
});

test("coding off: no usage block", async () => {
  const view = await renderUsage(false);
  expect(view.container.querySelector('[data-slot="sidebar-usage"]')).toBeNull();
});

test("the hub reports no limit: the block draws nothing, no fixture figure", async () => {
  const view = await renderUsage(true, false);
  expect(view.container.querySelector('[data-slot="sidebar-usage"]')).toBeNull();
  expect(view.container.textContent).not.toMatch(/%|\$/);
});

test("tapping a worker lists every window, and says when one was not reported", async () => {
  const view = await renderUsage(true);
  const row = rowFor(view.container, "Claude Code");
  // A finger: pointer, mouse, then click, as a browser sends them.
  await act(async () => { fireEvent.pointerDown(row, { pointerType: "touch" }); fireEvent.mouseDown(row); fireEvent.pointerUp(row, { pointerType: "touch" }); fireEvent.mouseUp(row); fireEvent.click(row, { detail: 1 }); });
  const panel = await waitFor(() => { const el = document.querySelector('[data-slot="sidebar-usage-windows"]'); if (!el) throw new Error("no panel"); return el; });
  expect(panel.querySelector('[data-slot="popover-title"]')!.textContent).toBe("Claude Code");
  expect(panel.textContent).toContain("5 hour limitNot reported");
  expect(panel.querySelector('[data-slot="progress-label"]')!.textContent).toBe("Weekly limit");
  expect(panel.querySelector('[data-slot="progress-value"]')!.textContent).toBe("23% used");
  expect(panel.querySelectorAll('[data-slot="progress-track"]').length).toBe(1);
  expect(panel.querySelector('[data-slot="usage-reset"]')!.textContent).toBe("Reset time not reported");
});

test("the meter turns warning at 80% and destructive at 100%", async () => {
  const view = renderWithQueryClient(<SidebarUsage />);
  await act(async () => {
    view.queryClient.setQueryData(["code-worker-options", "codex"], limits([{ window: "5 hour", label: "5-hour window", used_percent: 100 }, { window: "weekly", label: "Weekly limit", used_percent: 80 }]));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const row = rowFor(view.container, "Codex");
  expect(row.querySelector('[data-slot="progress-indicator"]')!.getAttribute("data-tone")).toBe("destructive");
  await act(async () => { fireEvent.click(row, { detail: 1 }); });
  const panel = await waitFor(() => { const el = document.querySelector('[data-slot="sidebar-usage-windows"]'); if (!el) throw new Error("no panel"); return el; });
  expect(Array.from(panel.querySelectorAll('[data-slot="progress-indicator"]')).map((e) => e.getAttribute("data-tone"))).toEqual(["destructive", "warning"]);
});
