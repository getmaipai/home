import { expect, test } from "bun:test";
import { OPEN_WORKSPACE_PANE_EVENT, requestOpenWorkspacePane, setWorkspacePaneOpen } from "@/shell/workspacePaneSignal";

test("the header asks the shell to open the workspace pane by event", () => {
  let asked = 0;
  const on = () => { asked += 1; };
  window.addEventListener(OPEN_WORKSPACE_PANE_EVENT, on);
  requestOpenWorkspacePane();
  window.removeEventListener(OPEN_WORKSPACE_PANE_EVENT, on);
  expect(asked).toBe(1);
  setWorkspacePaneOpen(true); setWorkspacePaneOpen(false);
});
