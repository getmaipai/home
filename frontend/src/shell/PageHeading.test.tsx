import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { PageHeading } from "@/shell/PageHeading";

describe("PageHeading", () => {
  test("renders the shared eyebrow and title hierarchy", () => {
    const view = render(<PageHeading eyebrow="Your apps">All apps</PageHeading>);
    expect(view.getByText("Your apps").tagName).toBe("P");
    expect(view.getByRole("heading", { level: 1, name: "All apps" }).className).toContain("text-section");
    expect(view.container.querySelector(".text-title, .text-hero")).toBeNull();
  });

  test("renders a section heading without an eyebrow at the same scale", () => {
    const view = render(<PageHeading level={2}>Yours</PageHeading>);
    expect(view.getByRole("heading", { level: 2, name: "Yours" }).className).toBe("text-section font-semibold");
    expect(view.queryByText("Your apps")).toBeNull();
  });
});
