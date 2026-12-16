import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { ContextRing } from "./ContextRing";

afterEach(cleanup);
const percent = (used: number) => render(<ContextRing context={{ used_tokens: used, window_tokens: 100000, source: "engine" }} />).container.textContent;

describe("context ring", () => {
  test("a little used reads under one percent, nothing used reads zero", () => {
    expect(percent(200)).toBe("<1%");
    cleanup();
    expect(percent(0)).toBe("0%");
    cleanup();
    expect(percent(52000)).toBe("52%");
  });
});
