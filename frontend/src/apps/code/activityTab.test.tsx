// SC6: the session record lists every event in order and its checkpoint row undoes.
import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ActivityTab } from "./ActivityTab";
import { codeApi, type CodeSession } from "./codeApi";

const kinds = [["command", { command: "ls" }], ["file_write", { path: "a.txt" }], ["approval", { what: "question" }], ["host_blocked", { host: "example.com" }], ["push", { branch: "code/x" }]] as const;
const spy = spyOn(codeApi, "events").mockImplementation(async () => kinds.map(([kind, detail], i) => ({ id: `cev-${i}`, at: `2026-12-16T10:0${i}:00Z`, kind, detail })));
afterEach(() => cleanup());
afterAll(() => { spy.mockRestore(); });

const session: CodeSession = { id: "csess-record", title: "Record", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, mode: "ask", state: "idle", tier: "standard", changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-16T10:10:00Z", checkpoints: [{ id: "ck-1", at: "2026-12-16T10:09:00Z", label: "Before the edit", files: 1 }] };

test("events show in time order and the checkpoint row undoes", async () => {
  const undone: string[] = [];
  const view = renderWithQueryClient(<ActivityTab session={session} activity={{ commands: [], files: [], plan: null }} onUndo={(id) => undone.push(id)} busy={false} />);
  await within(view.container).findByText("Ran ls");
  const body = view.container.textContent!;
  const order = ["Ran ls", "Wrote a.txt", "You answered a request", "Blocked the site example.com", "Pushed the branch code/x"].map((words) => body.indexOf(words));
  expect(order.every((at) => at >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  fireEvent.click(within(view.container).getByRole("button", { name: "Undo" }));
  expect(undone).toEqual(["ck-1"]);
});

test("a person steps through the record one entry at a time", async () => {
  const view = renderWithQueryClient(<ActivityTab session={session} activity={{ commands: [], files: [], plan: null }} onUndo={() => undefined} busy={false} />);
  const at = within(view.container);
  fireEvent.click(await at.findByRole("button", { name: "Step through" }));
  expect(view.container.textContent).toContain("1 of 6");
  expect(view.container.textContent).toContain("Ran ls"); expect(view.container.textContent).not.toContain("Wrote a.txt");
  fireEvent.click(at.getByRole("button", { name: "Next" }));
  expect(view.container.textContent).toContain("Wrote a.txt"); expect(view.container.textContent).not.toContain("Ran ls");
  fireEvent.click(at.getByRole("button", { name: "Previous" }));
  expect(view.container.textContent).toContain("Ran ls");
  fireEvent.click(at.getByRole("button", { name: "Show all" }));
  expect(view.container.textContent).toContain("Pushed the branch code/x");
});
