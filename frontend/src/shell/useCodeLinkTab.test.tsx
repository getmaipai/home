// CODE-08 step 7 (C24): an old Code link to the Notes or Terminal tab arrives as ?tab=code-notes before the workspace tabs exist
// (they register after the chat loads). The pane must still open on that tab once it is registered, once per link.
import { describe, expect, test } from "bun:test";
import { StrictMode } from "react";
import { renderHook } from "@testing-library/react";
import { useCodeLinkTab } from "@/shell/useCodeLinkTab";

const tab = (id: string) => ({ id });
type Props = { search: string; scope?: string; tabs: Array<{ id: string }> };

function setup(initial: Props) {
  const selected: string[] = []; let opened = 0;
  const hook = renderHook((props: Props) => useCodeLinkTab({ ...props, select: (id) => selected.push(id), open: () => { opened++; } }), { initialProps: initial });
  return { hook, selected, opened: () => opened };
}

describe("useCodeLinkTab", () => {
  test("selects the tab and opens the pane once the tab is registered, not before", () => {
    const s = setup({ search: "?conversation=cv1&tab=code-notes", tabs: [] });
    expect(s.selected).toEqual([]);
    s.hook.rerender({ search: "?conversation=cv1&tab=code-notes", tabs: [tab("code-changes"), tab("code-notes")] });
    expect(s.selected).toEqual(["code-notes"]);
    expect(s.opened()).toBe(1);
  });
  test("once per link: a later tab change or re-render does not pull the pane back", () => {
    const s = setup({ search: "?tab=code-terminal", tabs: [tab("code-terminal")] });
    s.hook.rerender({ search: "?tab=code-terminal", tabs: [tab("code-terminal"), tab("code-notes")] });
    expect(s.selected).toEqual(["code-terminal"]);
  });
  test("a different link applies again", () => {
    const s = setup({ search: "?tab=code-terminal", tabs: [tab("code-terminal"), tab("code-notes")] });
    s.hook.rerender({ search: "?tab=code-notes", tabs: [tab("code-terminal"), tab("code-notes")] });
    expect(s.selected).toEqual(["code-terminal", "code-notes"]);
  });
  test("a tab the session does not offer, a non-code tab and no tab do nothing", () => {
    for (const search of ["?tab=code-terminal", "?tab=tasks", ""]) {
      const s = setup({ search, tabs: [tab("code-notes")] });
      expect(s.selected).toEqual([]); expect(s.opened()).toBe(0);
    }
  });
  test("a second chat with the identical query fires again (the key is the conversation plus the tab)", () => {
    const tabs = [tab("code-notes")];
    const s = setup({ search: "?conversation=cvA&tab=code-notes", tabs });
    s.hook.rerender({ search: "?conversation=cvB&tab=code-notes", tabs });
    expect(s.selected).toEqual(["code-notes", "code-notes"]);
  });
  test("two chats whose address carries no conversation param are told apart by scope", () => {
    const tabs = [tab("code-notes")];
    const s = setup({ search: "?tab=code-notes", scope: "/chat/cvA", tabs });
    s.hook.rerender({ search: "?tab=code-notes", scope: "/chat/cvB", tabs });
    s.hook.rerender({ search: "?tab=code-notes", scope: "/chat/cvB", tabs });
    expect(s.selected).toEqual(["code-notes", "code-notes"]);
  });
  test("an unrelated param change while the tab stays in the URL does not pull the pane back after the person chose Talk", () => {
    const tabs = [tab("code-notes")];
    const s = setup({ search: "?conversation=cvA&tab=code-notes", tabs });
    expect(s.selected).toEqual(["code-notes"]);
    s.hook.rerender({ search: "?conversation=cvA&tab=code-notes&x=1", tabs });
    s.hook.rerender({ search: "?x=2&conversation=cvA&tab=code-notes", tabs });
    expect(s.selected).toEqual(["code-notes"]);
  });
  test("StrictMode's double mount fires once", () => {
    const selected: string[] = [];
    renderHook(() => useCodeLinkTab({ search: "?conversation=cvA&tab=code-notes", tabs: [tab("code-notes")], select: (id) => selected.push(id), open: () => {} }), { wrapper: StrictMode });
    expect(selected).toEqual(["code-notes"]);
  });
});
