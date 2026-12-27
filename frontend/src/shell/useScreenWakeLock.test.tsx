import { describe, expect, test, afterEach } from "bun:test";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { useScreenWakeLock } from "@/shell/useScreenWakeLock";

afterEach(() => { cleanup(); delete (navigator as unknown as { wakeLock?: unknown }).wakeLock; });

function fakeWakeLock() {
  const log = { requests: 0, releases: 0 };
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request: async () => { log.requests++; return { release: async () => { log.releases++; }, addEventListener() {} }; } } });
  return log;
}

describe("useScreenWakeLock", () => {
  test("holds the screen on while active and lets go after", async () => {
    const log = fakeWakeLock();
    const view = renderHook(({ on }) => useScreenWakeLock(on), { initialProps: { on: false } });
    expect(log.requests).toBe(0);
    view.rerender({ on: true });
    await waitFor(() => expect(log.requests).toBe(1));
    view.rerender({ on: false });
    await waitFor(() => expect(log.releases).toBe(1));
  });
  test("asks again when the page comes back into view", async () => {
    const log = fakeWakeLock();
    renderHook(() => useScreenWakeLock(true));
    await waitFor(() => expect(log.requests).toBe(1));
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(log.requests).toBe(2));
  });
  test("is silent where the browser has no wake lock", () => {
    expect(() => renderHook(() => useScreenWakeLock(true))).not.toThrow();
  });
});
