import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useSearchText } from "@/shell/pages/settings/useSearchText";

describe("useSearchText", () => {
  test("typing is kept while the stored copy lags behind", () => {
    const stored: string[] = [];
    const { result, rerender } = renderHook(({ value }) => useSearchText(value, (next) => { stored.push(next); }), { initialProps: { value: "" } });
    act(() => result.current[1]("r"));
    act(() => result.current[1]("re"));
    expect(result.current[0]).toBe("re");
    rerender({ value: "r" }); // the late echo of the first letter
    expect(result.current[0]).toBe("re");
    rerender({ value: "re" });
    expect(result.current[0]).toBe("re");
    expect(stored).toEqual(["r", "re"]);
  });

  test("a value from elsewhere replaces the text", () => {
    const { result, rerender } = renderHook(({ value }) => useSearchText(value, () => undefined), { initialProps: { value: "robot" } });
    expect(result.current[0]).toBe("robot");
    rerender({ value: "" }); // Escape or a link cleared the search
    expect(result.current[0]).toBe("");
  });
});
