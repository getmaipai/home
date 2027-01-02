// UI-SPEED-05: the sidebar opens in the state it was left in, from the first paint, not collapsed and then expanded when the setting arrives.
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api } from "@/lib/api";
import { RAIL_MEMORY_KEY, useRailExpanded } from "@/shell/useRailExpanded";

afterEach(() => { cleanup(); mock.restore(); localStorage.clear(); });
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>;

test("the first render uses the state this browser saw last, before the setting is read", () => {
  localStorage.setItem(RAIL_MEMORY_KEY("p1"), "1");
  spyOn(api, "settingsValues").mockImplementation(() => new Promise(() => {}) as never);
  const view = renderHook(() => useRailExpanded("p1"), { wrapper });
  expect(view.result.current[0]).toBe(true);
});

test("the setting, once read, wins and is remembered; a toggle is remembered at once", async () => {
  localStorage.setItem(RAIL_MEMORY_KEY("p1"), "1");
  spyOn(api, "settingsValues").mockResolvedValue([{ key: "ui.rail_expanded", value: false, source: "user" }] as never);
  spyOn(api, "setSetting").mockResolvedValue({} as never);
  const view = renderHook(() => useRailExpanded("p1"), { wrapper });
  await waitFor(() => expect(view.result.current[0]).toBe(false));
  expect(localStorage.getItem(RAIL_MEMORY_KEY("p1"))).toBe("0");
  act(() => view.result.current[1](true));
  expect(localStorage.getItem(RAIL_MEMORY_KEY("p1"))).toBe("1");
});

test("another person's remembered state is not used", () => {
  localStorage.setItem(RAIL_MEMORY_KEY("p1"), "1");
  spyOn(api, "settingsValues").mockImplementation(() => new Promise(() => {}) as never);
  expect(renderHook(() => useRailExpanded("p2"), { wrapper }).result.current[0]).toBe(false);
});
