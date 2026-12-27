import { afterEach, describe, expect, test } from "bun:test";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { ComputerNotice } from "@/apps/code/ComputerNotice";
import { ProjectAttached } from "@/apps/code/codeThreadParts";

afterEach(() => { cleanup(); window.localStorage.clear(); });

describe("I8: the admin notice is one aligned notice row", () => {
  test("in a coding chat it is a row aligned with the thread: info icon, text, a real Got it button", () => {
    const { container, getByRole } = render(<ComputerNotice quiet level="folders" />);
    const row = container.querySelector('[data-slot="code-computer-notice"]') as HTMLElement;
    // I14: the row starts at the thread's one left edge (px-2), not centered on its own width.
    expect(row.className).toContain("px-2");
    expect(row.className).not.toContain("justify-between");
    expect(row.querySelector('[data-slot="code-computer-notice-icon"]')).not.toBeNull();
    const button = getByRole("button", { name: "Got it" });
    expect(button.getAttribute("data-variant") ?? button.className).not.toContain("ghost");
    fireEvent.click(button);
    expect(container.querySelector('[data-slot="code-computer-notice"]')).toBeNull();
  });

  test("Project attached is its own row, adding no inset of its own to the thread's left edge", () => {
    const { container } = render(<ProjectAttached project="demo" where="Studio, main" />);
    const row = container.querySelector('[data-slot="code-project-attached"]') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.className).not.toMatch(/\bp[xl]-/);
  });
});
