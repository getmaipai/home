import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { PhotoSubjectAsk } from "@/shell/pages/companionFlow/PhotoSubjectAsk";

afterEach(cleanup);

test("asks the question once, and Yes and No each report their answer", () => {
  const answers: boolean[] = [];
  const view = render(<PhotoSubjectAsk answer={null} busy={false} onAnswer={(yes) => answers.push(yes)} />);
  expect(view.getAllByText("Is this you, or someone who said yes to this?")).toHaveLength(1);
  expect(view.getByRole("group", { name: "Is this you, or someone who said yes to this?" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Yes" })); fireEvent.click(view.getByRole("button", { name: "No" }));
  expect(answers).toEqual([true, false]);
});

test("the recorded answer shows as pressed, and the buttons are keyboard buttons that can be focused", () => {
  const view = render(<PhotoSubjectAsk answer="yes" busy={false} onAnswer={() => undefined} />);
  expect(view.getByRole("button", { name: "Yes" }).getAttribute("aria-pressed")).toBe("true"); expect(view.getByRole("button", { name: "No" }).getAttribute("aria-pressed")).toBe("false");
  const yes = view.getByRole("button", { name: "Yes" }) as HTMLButtonElement; yes.focus(); expect(document.activeElement).toBe(yes); expect(yes.tagName).toBe("BUTTON"); expect(yes.tabIndex).toBeGreaterThanOrEqual(0);
});

test("a busy screen disables both answers", () => {
  const view = render(<PhotoSubjectAsk answer={null} busy onAnswer={() => undefined} />);
  expect((view.getByRole("button", { name: "Yes" }) as HTMLButtonElement).disabled).toBe(true); expect((view.getByRole("button", { name: "No" }) as HTMLButtonElement).disabled).toBe(true);
});

test("after No it says You said no. with Change answer, which asks again and records nothing until a click", () => {
  const answers: boolean[] = [];
  const view = render(<PhotoSubjectAsk answer="no" busy={false} onAnswer={(yes) => answers.push(yes)} />);
  expect(view.getByText("You said no.")).toBeTruthy(); expect(view.queryByRole("button", { name: "Yes" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Change answer" }));
  expect(answers).toEqual([]); expect(view.getByText("Is this you, or someone who said yes to this?")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Yes" })); expect(answers).toEqual([true]);
});

test("PS-4: Yes and No are tap targets of at least 44 px (the control size)", () => {
  const view = render(<PhotoSubjectAsk answer={null} busy={false} onAnswer={() => undefined} />);
  for (const name of ["Yes", "No"]) expect(view.getByRole("button", { name }).className).toContain("h-[var(--control-height)]");
});
