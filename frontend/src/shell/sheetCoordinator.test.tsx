import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { SheetCoordinator, useSheetCoordinator } from "@/shell/sheetCoordinator";

describe("sheet coordinator", () => {
  test("opening either sheet replaces the other and closing only closes itself", () => {
    const { result } = renderHook(() => useSheetCoordinator(), { wrapper: SheetCoordinator });
    act(() => result.current.show("artifact"));
    expect(result.current.open).toBe("artifact");
    act(() => result.current.show("companion"));
    expect(result.current.open).toBe("companion");
    act(() => result.current.close("artifact"));
    expect(result.current.open).toBe("companion");
    act(() => result.current.close("companion"));
    expect(result.current.open).toBeNull();
  });
});
