// Keys to switch session or chat (Option/Alt+Up and Down) and to change mode (Shift+Tab in the message box).
import { afterEach, describe, expect, test } from "bun:test";
import { registerModeCycleShortcut, drawnChatOrder, registerStepShortcut, stepThrough } from "./chatShortcuts";

const off: (() => void)[] = [];
afterEach(() => { off.splice(0).forEach((stop) => stop()); document.body.innerHTML = ""; });

const press = (target: Element | Window, key: string, mods: Partial<KeyboardEventInit> = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });
  target.dispatchEvent(event);
  return event;
};
const add = (html: string) => { document.body.innerHTML = html; return document.body.querySelector("textarea, input, button, [tabindex]")!; };

describe("previous and next", () => {
  test("stepThrough wraps, enters from outside the list, and never steps onto itself", () => {
    expect(stepThrough(["a", "b", "c"], "a", 1)).toBe("b");
    expect(stepThrough(["a", "b", "c"], "a", -1)).toBe("c");
    expect(stepThrough(["a", "b", "c"], "c", 1)).toBe("a");
    expect(stepThrough(["a", "b"], "new", 1)).toBe("a");
    expect(stepThrough(["a", "b"], undefined, -1)).toBe("b");
    expect(stepThrough(["a"], "a", 1)).toBeUndefined();
    expect(stepThrough([], "a", 1)).toBeUndefined();
  });

  test("Alt with Up or Down steps; a box holding words and an open menu keep their arrows", () => {
    const steps: number[] = [];
    off.push(registerStepShortcut((delta) => steps.push(delta)));
    expect(press(window, "ArrowDown", { altKey: true }).defaultPrevented).toBe(true);
    press(window, "ArrowUp", { altKey: true });
    press(window, "ArrowUp");
    press(window, "ArrowUp", { altKey: true, shiftKey: true });
    press(add("<textarea></textarea>"), "ArrowDown", { altKey: true });
    const words = add("<textarea>two words</textarea>");
    press(words, "ArrowDown", { altKey: true });
    press(add('<div role="menu"><button>x</button></div>'), "ArrowDown", { altKey: true });
    expect(steps).toEqual([1, -1, 1]);
  });
});

describe("Shift+Tab changes mode", () => {
  const box = () => add('<div data-slot="aui_composer-shell"><textarea></textarea></div>');
  const setup = (modes = ["ask", "auto_edit", "plan", "full_access"]) => {
    const state = { mode: "ask", picked: [] as string[] };
    off.push(registerModeCycleShortcut({ modes: () => modes, current: () => state.mode, pick: (mode) => state.picked.push(mode) }));
    return state;
  };

  test("picks the next mode in order, and only from the message box", () => {
    const state = setup();
    expect(press(add("<button>x</button>"), "Tab", { shiftKey: true }).defaultPrevented).toBe(false);
    expect(press(box(), "Tab").defaultPrevented).toBe(false);
    expect(press(box(), "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(state.picked).toEqual(["auto_edit"]);
  });

  test("a pick that was turned down is passed over; one that landed is the new starting point", () => {
    const state = setup();
    const target = box();
    press(target, "Tab", { shiftKey: true });
    press(target, "Tab", { shiftKey: true });
    expect(state.picked).toEqual(["auto_edit", "plan"]);
    state.mode = "plan";
    press(target, "Tab", { shiftKey: true });
    expect(state.picked).toEqual(["auto_edit", "plan", "full_access"]);
  });
});

describe("the order the keys walk the chats in", () => {
  test("is the order the column draws: needs you, then pinned, then the rest, a helper under its parent", () => {
    const at = (hour: number) => new Date(2027, 0, 1, hour);
    const threads = [
      { id: "older", at: at(1) }, { id: "helper", at: at(9) }, { id: "pin", pinned: true, at: at(2) }, { id: "newlyWaiting", at: at(8) },
      { id: "parent", at: at(3) }, { id: "longWaiting", at: at(4) },
    ];
    const rows = { newlyWaiting: { attention: true }, longWaiting: { attention: true }, helper: { parentId: "parent" } };
    expect(drawnChatOrder(threads, rows, null)).toEqual(["longWaiting", "newlyWaiting", "pin", "parent", "helper", "older"]);
  });

  test("leaves out chats the filter hides", () => {
    expect(drawnChatOrder([{ id: "a" }, { id: "b" }], undefined, new Set(["b"]))).toEqual(["b"]);
  });
});
