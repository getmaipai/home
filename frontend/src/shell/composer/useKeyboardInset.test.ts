import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installKeyboardInset, keyboardInsetOf } from "./useKeyboardInset";

class FakeViewport extends EventTarget { height = 812; offsetTop = 0; }
function fakeRoot() {
  const vars = new Map<string, string>();
  const attrs = new Map<string, string>();
  return { vars, attrs, style: { setProperty: (k: string, v: string) => void vars.set(k, v), removeProperty: (k: string) => void vars.delete(k) }, setAttribute: (k: string, v: string) => void attrs.set(k, v), removeAttribute: (k: string) => void attrs.delete(k) };
}

describe("keyboardInsetOf", () => {
  test("a keyboard is the gap between the layout viewport and the visual one", () => {
    expect(keyboardInsetOf({ height: 500, offsetTop: 0 }, 812)).toBe(312);
  });
  test("a scrolled visual viewport does not count as keyboard", () => {
    expect(keyboardInsetOf({ height: 500, offsetTop: 312 }, 812)).toBe(0);
  });
  test("a collapsing browser bar (under 120px) is not a keyboard", () => {
    expect(keyboardInsetOf({ height: 770, offsetTop: 0 }, 812)).toBe(0);
  });
});

describe("installKeyboardInset", () => {
  test("sets --keyboard-inset and data-keyboard on resize, clears them when the keyboard closes", () => {
    const vv = new FakeViewport();
    const root = fakeRoot();
    const stop = installKeyboardInset({ visualViewport: vv, innerHeight: 812 } as never, root as never);
    expect(root.vars.get("--keyboard-inset")).toBe("0px");
    vv.height = 500;
    vv.dispatchEvent(new Event("resize"));
    expect(root.vars.get("--keyboard-inset")).toBe("312px");
    expect(root.attrs.get("data-keyboard")).toBe("open");
    vv.height = 812;
    vv.dispatchEvent(new Event("resize"));
    expect(root.vars.get("--keyboard-inset")).toBe("0px");
    expect(root.attrs.has("data-keyboard")).toBe(false);
    stop();
    vv.height = 400;
    vv.dispatchEvent(new Event("resize"));
    expect(root.vars.has("--keyboard-inset")).toBe(false);
  });
  test("a browser without visualViewport is left alone", () => {
    const root = fakeRoot();
    installKeyboardInset({ innerHeight: 812 } as never, root as never)();
    expect(root.vars.size).toBe(0);
  });
});

describe("phone heights and the bottom edge", () => {
  const tokens = readFileSync(join(import.meta.dir, "../tokens.css"), "utf8");
  test("the chat workspace height is dynamic and shrinks by the keyboard, never 100vh or 100svh", () => {
    const rule = tokens.slice(tokens.indexOf('[data-slot="rail-workspace"]:has([data-slot="chat-shell"]),\n[data-slot="rail-workspace"]:has([data-slot="next-chat-showcase-shell"]) {'));
    expect(rule.slice(0, 400)).toContain("calc(100dvh - var(--keyboard-inset, 0px))");
    expect(tokens).not.toMatch(/height:\s*100svh/);
  });
  test("a phone keeps the home indicator clear, and drops that padding while the keyboard is open", () => {
    expect(tokens).toMatch(/padding-bottom:\s*env\(safe-area-inset-bottom, 0px\)/);
    expect(tokens).toContain('html[data-keyboard="open"]');
  });
});
