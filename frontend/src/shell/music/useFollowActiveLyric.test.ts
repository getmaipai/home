import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, renderHook } from "@testing-library/react";
import { FOLLOW_PAUSE_MS, useFollowActiveLyric } from "./useFollowActiveLyric";

type Call = { line: string; options: ScrollIntoViewOptions };
let calls: Call[];
let clock: number;
let reduced: boolean;
const savedNow = Date.now;
const savedMatchMedia = window.matchMedia;

function build() {
  const root = document.createElement("div");
  root.innerHTML = '<ol data-slot="lyrics-list"><li><button data-active="true">First</button></li><li><button>Second</button></li></ol>';
  document.body.append(root);
  for (const button of root.querySelectorAll<HTMLElement>("button")) {
    button.scrollIntoView = ((options: ScrollIntoViewOptions) => { calls.push({ line: button.textContent ?? "", options }); }) as typeof button.scrollIntoView;
  }
  const setActive = (index: number) => root.querySelectorAll("button").forEach((button, at) => { if (at === index) button.setAttribute("data-active", "true"); else button.removeAttribute("data-active"); });
  return { root, setActive };
}

beforeEach(() => {
  calls = []; clock = 1_000_000; reduced = false;
  Date.now = () => clock;
  window.matchMedia = ((query: string) => ({ matches: reduced && query.includes("prefers-reduced-motion"), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
});
afterEach(() => { cleanup(); document.body.innerHTML = ""; Date.now = savedNow; window.matchMedia = savedMatchMedia; });

describe("details lyrics follow the playing line", () => {
  test("scrolls the active line to the center, smoothly, when time advances", () => {
    const { root, setActive } = build();
    const ref = { current: root };
    const { rerender } = renderHook(({ time }) => useFollowActiveLyric(ref, time), { initialProps: { time: 0 } });
    expect(calls).toEqual([{ line: "First", options: { block: "center", behavior: "smooth" } }]);
    setActive(1);
    rerender({ time: 5 });
    expect(calls.at(-1)).toEqual({ line: "Second", options: { block: "center", behavior: "smooth" } });
    expect(calls.length).toBe(2);
  });

  test("does not scroll again while the same line stays active", () => {
    const { root } = build();
    const ref = { current: root };
    const { rerender } = renderHook(({ time }) => useFollowActiveLyric(ref, time), { initialProps: { time: 0 } });
    rerender({ time: 0.5 });
    rerender({ time: 1 });
    expect(calls.length).toBe(1);
  });

  test("leaves the list alone for 4 seconds after a manual scroll, then follows again", () => {
    expect(FOLLOW_PAUSE_MS).toBe(4_000);
    const { root, setActive } = build();
    const ref = { current: root };
    const { rerender } = renderHook(({ time }) => useFollowActiveLyric(ref, time), { initialProps: { time: 0 } });
    calls.length = 0;
    root.querySelector("ol")!.dispatchEvent(new Event("wheel", { bubbles: true }));
    setActive(1);
    clock += 3_900;
    rerender({ time: 5 });
    expect(calls).toEqual([]);
    clock += 200;
    rerender({ time: 6 });
    expect(calls).toEqual([{ line: "Second", options: { block: "center", behavior: "smooth" } }]);
  });

  test("uses instant scrolling when the person prefers reduced motion", () => {
    reduced = true;
    const { root } = build();
    renderHook(() => useFollowActiveLyric({ current: root }, 0));
    expect(calls).toEqual([{ line: "First", options: { block: "center", behavior: "instant" } }]);
  });

  test("does nothing without a lyrics list or an active line", () => {
    const root = document.createElement("div");
    root.innerHTML = '<ol data-slot="lyrics-list"><li><button>Only</button></li></ol>';
    expect(() => renderHook(() => useFollowActiveLyric({ current: root }, 0))).not.toThrow();
    expect(() => renderHook(() => useFollowActiveLyric({ current: null }, 0))).not.toThrow();
  });
});
