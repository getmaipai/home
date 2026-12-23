import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Dialog, DialogContent } from "@maipai/ui/src/ui/dialog";
import { NewSessionChoices } from "@/apps/code/NewSessionChoices";
import type { CodeSession } from "@/apps/code/codeApi";
import { useSelfEditConfirm } from "@/apps/code/useSelfEditConfirm";

afterEach(() => cleanup());

const session: CodeSession = {
  id: "csess-abc123", title: "Check every backup", mode: "ask", state: "idle", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z",
  repo: { kind: "none", base_branch: "main", work_branch: "code/x" },
};


function Picker({ apply }: { apply: (mode: CodeSession["mode"]) => void }) {
  const confirm = useSelfEditConfirm(apply);
  return <><button type="button" onClick={() => confirm.pick("auto_edit")}>self</button><button type="button" onClick={() => confirm.pick("plan")}>plan</button>{confirm.dialog}</>;
}

test("edits-by-itself takes a second yes, the other modes do not", () => {
  const apply = mock(() => {});
  const view = render(<Picker apply={apply} />);
  fireEvent.click(view.getByText("plan"));
  expect(apply).toHaveBeenLastCalledWith("plan");
  fireEvent.click(view.getByText("self"));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(view.getByText("Allow edits by itself?")).toBeTruthy();
  expect(view.getByText("Edit files and run commands in this workspace without asking each time. It cannot leave the workspace folder, and the network stays off. Your Allow is recorded. You can switch back at any time.")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Allow" }));
  expect(apply).toHaveBeenLastCalledWith("auto_edit");
});

test("saying no keeps the mode as it was", () => {
  const apply = mock(() => {});
  const view = render(<Picker apply={apply} />);
  fireEvent.click(view.getByText("self"));
  fireEvent.click(view.getByRole("button", { name: "Keep asking" }));
  expect(apply).not.toHaveBeenCalled();
});

test("picking edits-by-itself on the New session card asks before it takes", () => {
  const view = render(<MemoryRouter><Dialog open><DialogContent><NewSessionChoices session={session} onClose={() => {}} /></DialogContent></Dialog></MemoryRouter>);
  const screen = within(document.body);
  fireEvent.click(screen.getByRole("button", { name: "What the agent may do" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /Edits by itself/ }));
  expect(screen.getByText("Allow edits by itself?")).toBeTruthy();
  view.unmount();
});
