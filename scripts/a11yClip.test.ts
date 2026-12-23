import { describe, expect, test } from "bun:test";
import { isVisuallyHiddenBox } from "./a11yClip";

const srOnly = { width: 1, height: 1, overflow: "hidden", clip: "rect(0px, 0px, 0px, 0px)", clipPath: "none", focused: false };

describe("the a11y capture only exempts a real screen-reader-only box", () => {
  test("the Tailwind sr-only pattern is exempt", () => { expect(isVisuallyHiddenBox(srOnly)).toBe(true); });
  test("an inset clip-path variant is exempt", () => { expect(isVisuallyHiddenBox({ ...srOnly, clip: "auto", clipPath: "inset(50%)" })).toBe(true); });
  test("visible text under a button is still flagged: a big box is never exempt", () => { expect(isVisuallyHiddenBox({ ...srOnly, width: 120, height: 24 })).toBe(false); });
  test("a 1px box that is not clipped is still flagged", () => { expect(isVisuallyHiddenBox({ ...srOnly, clip: "auto", clipPath: "none" })).toBe(false); });
  test("a 1px box with visible overflow is still flagged", () => { expect(isVisuallyHiddenBox({ ...srOnly, overflow: "visible" })).toBe(false); });
  test("the skip link while focused is visible, so it is judged like other text", () => { expect(isVisuallyHiddenBox({ ...srOnly, focused: true })).toBe(false); });
});
