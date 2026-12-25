// Rule 12 step 11: the redirect table for the old Code links. Pure: the page tests (CodeRedirect.test.tsx) cover the wiring.
import { describe, expect, test } from "bun:test";
import { CODE_REDIRECT_KEY, codeAddressAction, codeLinkOf, codeRedirectMode, codeRedirectPath, codeRailHidden } from "@/shell/codeRedirect";

describe("codeLinkOf", () => {
  test.each([
    ["/apps/code", "", { kind: "list" }],
    ["/apps/code/", "", { kind: "list" }],
    ["/apps/code/csess-abc1", "", { kind: "session", sessionId: "csess-abc1", tab: null }],
    ["/apps/code/csess-abc1", "?tab=terminal", { kind: "session", sessionId: "csess-abc1", tab: "terminal" }],
    ["/apps/code/csess-abc1/notes", "", { kind: "session", sessionId: "csess-abc1", tab: "notes" }],
    ["/apps/code/csess-abc1/terminal", "", { kind: "session", sessionId: "csess-abc1", tab: "terminal" }],
    ["/apps/code/csess-abc1", "?tab=bogus", { kind: "session", sessionId: "csess-abc1", tab: null }],
    ["/apps/code/not-a-session", "", { kind: "list" }],
    ["/apps/code", "?conversation=cv1", { kind: "keep", conversationId: "cv1" }],
  ])("%s%s", (path, search, want) => { expect(codeLinkOf(path, search)).toEqual(want as never); });
});

describe("codeRedirectPath", () => {
  test("the list goes to chat with the Code filter", () => { expect(codeRedirectPath({ kind: "list" }, null)).toBe("/chat?kind=workspace"); });
  test("a session goes to its chat", () => { expect(codeRedirectPath({ kind: "session", sessionId: "csess-a", tab: null }, "cv1")).toBe("/chat?conversation=cv1"); });
  test("the Terminal and Notes links open that tab of the workspace pane", () => {
    expect(codeRedirectPath({ kind: "session", sessionId: "csess-a", tab: "terminal" }, "cv1")).toBe("/chat?conversation=cv1&tab=code-terminal");
    expect(codeRedirectPath({ kind: "session", sessionId: "csess-a", tab: "notes" }, "cv1")).toBe("/chat?conversation=cv1&tab=code-notes");
  });
  test("an unknown session falls to the Code filter", () => { expect(codeRedirectPath({ kind: "session", sessionId: "csess-a", tab: "notes" }, null)).toBe("/chat?kind=workspace"); });
  test("the key is the one household setting", () => { expect(CODE_REDIRECT_KEY).toBe("coding.legacy_redirect"); });
});

describe("codeRedirectMode", () => {
  test("a stored true is redirect, false is off, the three values are themselves", () => {
    expect(codeRedirectMode(true)).toBe("redirect");
    expect(codeRedirectMode(false)).toBe("off");
    for (const v of ["redirect", "moved_page", "filtered_view", "off"] as const) expect(codeRedirectMode(v)).toBe(v);
  });
  test("anything else, and nothing at all, is redirect (never the old Code screens by accident)", () => {
    for (const v of [undefined, null, "", "on", "OFF", 0, 1, {}, []]) expect(codeRedirectMode(v)).toBe("redirect");
  });
});

// CODE-09 (C32): one table, every address, every value. `screen` is the Code screen the route draws (the old one for `off`, the filtered list for `filtered_view`).
describe("codeAddressAction: the per-address table for the four values", () => {
  const list = { kind: "list" } as const;
  const session = { kind: "session", sessionId: "csess-abc1", tab: null } as const;
  const tab = { kind: "session", sessionId: "csess-abc1", tab: "terminal" } as const;
  const keep = { kind: "keep", conversationId: "cv1" } as const;
  test.each([
    ["redirect", list, "to_filter"], ["redirect", session, "to_chat"], ["redirect", tab, "to_chat"], ["redirect", keep, "screen"],
    ["moved_page", list, "moved_page"], ["moved_page", session, "moved_page"], ["moved_page", tab, "moved_page"], ["moved_page", keep, "moved_page"],
    ["filtered_view", list, "screen"], ["filtered_view", session, "to_chat"], ["filtered_view", tab, "to_chat"], ["filtered_view", keep, "to_chat"],
    ["off", list, "screen"], ["off", session, "screen"], ["off", tab, "screen"], ["off", keep, "screen"],
  ] as const)("%s, %j", (mode, link, want) => { expect(codeAddressAction(mode, link)).toBe(want); });
  test("the app's own jump from a chat to its start-workspace form draws the screen under every value", () => {
    for (const mode of ["redirect", "moved_page", "filtered_view", "off"] as const) expect(codeAddressAction(mode, keep, true)).toBe("screen");
  });
  test("the redirect path of a ?conversation= address is that chat", () => { expect(codeRedirectPath(keep, null)).toBe("/chat?conversation=cv1"); });
  test("the rail row: hidden for redirect and moved_page, shown for filtered_view and off", () => {
    expect(["redirect", "moved_page", "filtered_view", "off"].map((m) => codeRailHidden(m as never))).toEqual([true, true, false, false]);
  });
  test("a stored value maps as the hub maps it, four values", () => {
    expect(["filtered_view", true, false, "banana", undefined].map(codeRedirectMode)).toEqual(["filtered_view", "redirect", "off", "redirect", "redirect"]);
  });
});
