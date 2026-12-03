import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { ShellSkeleton } from "@/shell/ShellSkeleton";

afterEach(cleanup);

describe("ShellSkeleton", () => {
  test("is one labelled status with a rail column and a content column of skeletons (UI-U6)", () => {
    const view = render(<ShellSkeleton />);
    const status = view.getByRole("status", { name: "Loading MaiPai Home" });
    expect(status).toBeTruthy();
    expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(4);
    expect(status.querySelector('[data-testid="shell-skeleton-rail"] [data-slot="skeleton"]')).toBeTruthy();
    expect(status.querySelector('[data-testid="shell-skeleton-content"] [data-slot="skeleton"]')).toBeTruthy();
    expect(view.queryByRole("progressbar")).toBeNull();
  });
});
