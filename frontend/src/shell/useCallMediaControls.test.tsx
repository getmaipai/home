import { describe, expect, test, afterEach, mock } from "bun:test";
import { cleanup, renderHook } from "@testing-library/react";
import { useCallMediaControls } from "@/shell/useCallMediaControls";

afterEach(() => { cleanup(); delete (navigator as unknown as { mediaSession?: unknown }).mediaSession; });

function fakeSession() {
  const handlers: Record<string, (() => void) | null> = {};
  const mic: boolean[] = [];
  Object.defineProperty(navigator, "mediaSession", { configurable: true, value: { setActionHandler: (a: string, h: (() => void) | null) => { handlers[a] = h; }, setMicrophoneActive: (on: boolean) => { mic.push(on); } } });
  return { handlers, mic };
}

describe("useCallMediaControls", () => {
  test("offers hang up and mute on the lock screen during a call only", () => {
    const { handlers, mic } = fakeSession();
    const end = mock(() => {});
    const toggle = mock(() => {});
    const view = renderHook(({ on, muted }) => useCallMediaControls(on, muted, toggle, end), { initialProps: { on: true, muted: false } });
    handlers.hangup!();
    handlers.togglemicrophone!();
    expect(end).toHaveBeenCalledTimes(1);
    expect(toggle).toHaveBeenCalledTimes(1);
    view.rerender({ on: true, muted: true });
    expect(mic.at(-1)).toBe(false);
    view.rerender({ on: false, muted: false });
    expect(handlers.hangup).toBeNull();
    expect(handlers.togglemicrophone).toBeNull();
  });
  test("survives a browser that rejects the call actions", () => {
    Object.defineProperty(navigator, "mediaSession", { configurable: true, value: { setActionHandler: () => { throw new TypeError("no"); } } });
    expect(() => renderHook(() => useCallMediaControls(true, false, () => {}, () => {}))).not.toThrow();
  });
});
