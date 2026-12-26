import { afterEach, describe, expect, test } from "bun:test";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { ComputerNotice } from "@/apps/code/ComputerNotice";
import { ProjectAttached } from "@/apps/code/codeThreadParts";

afterEach(() => { cleanup(); window.localStorage.clear(); });

describe("I8: the admin notice is one aligned notice row", () => {
  test("in a coding chat it is a row aligned with the thread: info icon, text, a real Got it button", () => {
    const { container, getByRole } = render(<ComputerNotice quiet level="folders" />);
    const row = container.querySelector('[data-slot="code-computer-notice"]') as HTMLElement;
    expect(row.className).toContain("mx-auto");
    expect(row.className).toContain("max-w-3xl");
    expect(row.className).not.toContain("justify-between");
    expect(row.querySelector('[data-slot="code-computer-notice-icon"]')).not.toBeNull();
    const button = getByRole("button", { name: "Got it" });
    expect(button.getAttribute("data-variant") ?? button.className).not.toContain("ghost");
    fireEvent.click(button);
    expect(container.querySelector('[data-slot="code-computer-notice"]')).toBeNull();
  });

  test("Project attached is its own row on the same thread column", () => {
    const { container } = render(<ProjectAttached project="demo" where="Studio, main" />);
    const row = container.querySelector('[data-slot="code-project-attached"]') as HTMLElement;
    expect(row.className).toContain("mx-auto");
    expect(row.className).toContain("max-w-3xl");
  });
});
