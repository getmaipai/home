// Rule 12 step 11: the redirect table for the old Code links. Pure: the page tests (CodeRedirect.test.tsx) cover the wiring.
import { describe, expect, test } from "bun:test";
import { CODE_REDIRECT_KEY, codeLinkOf, codeRedirectMode, codeRedirectPath } from "@/shell/codeRedirect";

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
    ["/apps/code", "?conversation=cv1", { kind: "keep" }],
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
    for (const v of ["redirect", "moved_page", "off"] as const) expect(codeRedirectMode(v)).toBe(v);
  });
  test("anything else, and nothing at all, is redirect (never the old Code screens by accident)", () => {
    for (const v of [undefined, null, "", "on", "OFF", 0, 1, {}, []]) expect(codeRedirectMode(v)).toBe("redirect");
  });
});
