// CHAT-14: a long fenced block in a reply folds to its first lines behind a
// "Show all N lines" control; Copy still copies every line. The fold is the
// kit's own (MarkdownText); this pins that the chat's path reaches it.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MarkdownDocument } from "@/shell/pages/MarkdownDocument";

afterEach(cleanup);

const lines = (n: number) => Array.from({ length: n }, (_, i) => `const line${i + 1} = ${i + 1};`);
const reply = (n: number) => "Here you go:\n\n```ts\n" + lines(n).join("\n") + "\n```\n";

describe("long code blocks fold (CHAT-14)", () => {
  test("a 60 line block is folded, expands, and folds again", async () => {
    const { container, findByRole, getByRole } = render(<MarkdownDocument text={reply(60)} />);
    const toggle = await findByRole("button", { name: "Show all 60 lines" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("[data-folded]")).toBeTruthy();
    fireEvent.click(toggle);
    expect(getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("[data-folded]")).toBeNull();
    fireEvent.click(getByRole("button", { name: "Show less" }));
    expect(container.querySelector("[data-folded]")).toBeTruthy();
  });

  test("a 10 line block has no fold control", async () => {
    const { container } = render(<MarkdownDocument text={reply(10)} />);
    await waitFor(() => expect(container.querySelector(".aui-code-header-root")).toBeTruthy());
    expect(container.querySelector("[data-folded]")).toBeNull();
    expect(container.textContent).not.toContain("Show all");
  });

  test("Copy copies all 60 lines while folded", async () => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => { copied = t; } } });
    const { findByRole } = render(<MarkdownDocument text={reply(60)} />);
    await findByRole("button", { name: "Show all 60 lines" });
    fireEvent.click(await findByRole("button", { name: "Copy" }));
    await waitFor(() => expect(copied.trim()).toBe(lines(60).join("\n")));
  });
});
