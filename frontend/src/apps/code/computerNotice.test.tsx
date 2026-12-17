import { describe, expect, test } from "bun:test";
import { render, cleanup } from "@testing-library/react";
import { ComputerNotice } from "./ComputerNotice";

describe("the computer notice (PC-GRANTS-01)", () => {
  test("every computer session says admins can see the commands; only whole machine says there is no sandbox", () => {
    const narrow = render(<ComputerNotice level="folders" />);
    expect(narrow.container.textContent).toContain("Admins can see who ran which commands on this computer");
    expect(narrow.container.textContent).not.toContain("no sandbox");
    cleanup();
    const whole = render(<ComputerNotice level="machine" />);
    expect(whole.container.textContent).toContain("Whole machine: no sandbox.");
    expect(whole.container.textContent).toContain("Admins can see who ran which commands");
    cleanup();
  });
});
