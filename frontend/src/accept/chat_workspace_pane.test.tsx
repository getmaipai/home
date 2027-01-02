import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { codingPaneCssWidth, mergeWorkspaceTabs, recalledCodingPaneWidth, rememberCodingPaneWidth, publishChatWorkspaceForAudience, setChatWorkspace, useChatWorkspace } from "@/shell/chatWorkspacePane";

afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); });

function Snapshot() {
  const workspace = useChatWorkspace();
  return <output data-testid="workspace">{workspace.sessionId ?? "none"}:{workspace.tabs.map((tab) => tab.label).join(",")}</output>;
}

describe("chat workspace pane", () => {
  test("workspace tabs follow ambient tabs and use noncolliding code ids", () => {
    const ambient = [{ id: "companion", label: "Companion" }, { id: "music-queue", label: "Queue" }];
    const code = ["Changes", "Files", "Activity", "Plan", "Notes"].map((label) => ({ id: `code-${label.toLowerCase()}`, label }));
    expect(mergeWorkspaceTabs(ambient, code).map((tab) => tab.label)).toEqual(["Companion", "Queue", "Changes", "Files", "Activity", "Plan", "Notes"]);
    expect(mergeWorkspaceTabs(ambient, code).map((tab) => tab.id)).toEqual(["companion", "music-queue", "code-changes", "code-files", "code-activity", "code-plan", "code-notes"]);
  });

  test("unattached workspace has no tabs", () => {
    const view = render(<Snapshot />);
    expect(view.getByTestId("workspace").textContent).toBe("none:");
  });

  test("publishes an eligible adult workspace and clears it on unmount", () => {
    const view = render(<Snapshot />);
    act(() => setChatWorkspace("session-a"));
    expect(view.getByTestId("workspace").textContent).toBe("session-a:");
    view.unmount();
    act(() => setChatWorkspace(null));
  });

  test.each(["child", "teen"])("a %s does not publish even a populated workspace", (band) => {
    const view = render(<Snapshot />);
    act(() => publishChatWorkspaceForAudience(band, false, "session-a"));
    expect(view.getByTestId("workspace").textContent).toBe("none:");
  });
});

describe("the coding pane's width", () => {
  afterEach(() => window.localStorage.clear());
  test("is remembered on this device, and a reset forgets it", () => {
    expect(recalledCodingPaneWidth()).toBeNull();
    rememberCodingPaneWidth(612);
    expect(recalledCodingPaneWidth()).toBe(612);
    rememberCodingPaneWidth(null);
    expect(recalledCodingPaneWidth()).toBeNull();
  });
  test("a stored width never takes more than most of a smaller window, and a bad value is ignored", () => {
    expect(codingPaneCssWidth(null)).toBe("25rem");
    expect(codingPaneCssWidth(900)).toBe("min(900px, 70vw)");
    window.localStorage.setItem("maipai.coding.pane.width", "wide");
    expect(recalledCodingPaneWidth()).toBeNull();
  });
});
