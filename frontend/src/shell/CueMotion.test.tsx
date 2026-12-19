import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, render } from "@testing-library/react";
import { CueMotion } from "./CueMotion";
import { CUE_GAP_MS, __resetCompanionCueForTests, emitCompanionCue } from "@/lib/companionCue";

// FEEL-9: the web avatar shows the hub's cue names; the 3 s gap and reduced motion hold.
let animate: ReturnType<typeof mock>;
beforeEach(() => {
  __resetCompanionCueForTests();
  animate = mock(() => undefined);
  (HTMLElement.prototype as unknown as { animate: unknown }).animate = animate;
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never;
});
afterEach(() => { delete (HTMLElement.prototype as unknown as { animate?: unknown }).animate; });

describe("CueMotion", () => {
  test("a notice glances for under a second, an offer is held three seconds, and a cue inside the gap is dropped", () => {
    render(<CueMotion><span>face</span></CueMotion>);
    act(() => emitCompanionCue("notice", 10_000));
    expect(animate).toHaveBeenCalledTimes(1);
    expect((animate.mock.calls[0] as unknown as [unknown, KeyframeAnimationOptions])[1].duration).toBeLessThan(1000);
    act(() => emitCompanionCue("offer", 10_000 + CUE_GAP_MS - 1));
    expect(animate).toHaveBeenCalledTimes(1);
    act(() => emitCompanionCue("offer", 10_000 + CUE_GAP_MS));
    expect(animate).toHaveBeenCalledTimes(2);
    expect((animate.mock.calls[1] as unknown as [unknown, KeyframeAnimationOptions])[1].duration).toBe(3000);
  });

  test("nothing moves under reduced motion", () => {
    window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never;
    render(<CueMotion><span>face</span></CueMotion>);
    act(() => emitCompanionCue("notice", 50_000));
    expect(animate).not.toHaveBeenCalled();
  });
});
