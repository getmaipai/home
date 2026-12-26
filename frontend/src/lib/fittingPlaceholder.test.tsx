import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { pickFittingPlaceholder, useFittingPlaceholder } from "@/lib/fittingPlaceholder";

afterEach(cleanup);

// 10 px a character, so the arithmetic in the cases reads directly.
const measure = (text: string) => text.length * 10;
const CANDIDATES = ["Send a message...", "Message", ""];

test("a wide field keeps the long placeholder", () => {
  expect(pickFittingPlaceholder(CANDIDATES, 300, measure)).toBe("Send a message...");
});

test("a child profile's narrow phone field (114 px) drops to the whole word Message, never a cut phrase", () => {
  expect(pickFittingPlaceholder(CANDIDATES, 114, measure)).toBe("Message");
});

test("a field too narrow for any word (59 px at 320) shows no placeholder instead of a cut word", () => {
  expect(pickFittingPlaceholder(CANDIDATES, 59, measure)).toBe("");
});

test("no layout yet (width 0) keeps the first candidate", () => {
  expect(pickFittingPlaceholder(CANDIDATES, 0, measure)).toBe("Send a message...");
});

function Probe() {
  const { ref, placeholder } = useFittingPlaceholder(CANDIDATES);
  return <textarea ref={ref} aria-label="probe" placeholder={placeholder} />;
}

test("the hook renders the first candidate when nothing can be measured", () => {
  const view = render(<Probe />);
  expect((view.getByLabelText("probe") as HTMLTextAreaElement).placeholder).toBe("Send a message...");
});
