import { describe, expect, test } from "bun:test";
import { decideEnter, enterSubmitMode } from "@/apps/chat/composerEnter";

type Case = { name: string; isTouch: boolean; setting: "auto" | "on" | "off"; shift?: boolean; ctrlOrMeta?: boolean; isComposing?: boolean; want: "send" | "newline" };

const cases: Case[] = [
  { name: "desktop default: Enter sends", isTouch: false, setting: "auto", want: "send" },
  { name: "desktop default: Shift+Enter is a new line", isTouch: false, setting: "auto", shift: true, want: "newline" },
  { name: "phone default: Return is a new line", isTouch: true, setting: "auto", want: "newline" },
  { name: "phone default: Shift+Return is a new line", isTouch: true, setting: "auto", shift: true, want: "newline" },
  { name: "phone default: Ctrl or Cmd+Enter (attached keyboard) sends", isTouch: true, setting: "auto", ctrlOrMeta: true, want: "send" },
  { name: "Enter sends on, phone: Return sends", isTouch: true, setting: "on", want: "send" },
  { name: "Enter sends on, phone: Shift+Return is a new line", isTouch: true, setting: "on", shift: true, want: "newline" },
  { name: "Enter sends off, desktop: Enter is a new line", isTouch: false, setting: "off", want: "newline" },
  { name: "Enter sends off, desktop: Ctrl+Enter sends", isTouch: false, setting: "off", ctrlOrMeta: true, want: "send" },
  { name: "composing never sends (desktop)", isTouch: false, setting: "auto", isComposing: true, want: "newline" },
  { name: "composing never sends (setting on)", isTouch: true, setting: "on", isComposing: true, want: "newline" },
  { name: "composing never sends (Ctrl+Enter)", isTouch: false, setting: "auto", ctrlOrMeta: true, isComposing: true, want: "newline" },
];

describe("decideEnter", () => {
  test.each(cases)("$name", ({ name: _name, shift = false, ctrlOrMeta = false, isComposing = false, want, ...rest }) => {
    expect(decideEnter({ ...rest, shift, ctrlOrMeta, isComposing })).toBe(want);
  });
});

describe("enterSubmitMode", () => {
  test("plain Enter sends maps to enter, otherwise Ctrl or Cmd+Enter", () => {
    expect(enterSubmitMode({ isTouch: false, setting: "auto" })).toBe("enter");
    expect(enterSubmitMode({ isTouch: true, setting: "auto" })).toBe("ctrlEnter");
    expect(enterSubmitMode({ isTouch: true, setting: "on" })).toBe("enter");
    expect(enterSubmitMode({ isTouch: false, setting: "off" })).toBe("ctrlEnter");
  });
});
