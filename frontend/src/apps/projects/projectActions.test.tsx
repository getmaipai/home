import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ProjectDetailPage } from "./ProjectDetailPage";
import { fakeHub, person, renderAt, worktree, WORKTREES, type FakeHub } from "./projectsTestKit";

const original = globalThis.fetch;
let hub: FakeHub;
const WITH_CHECKPOINT = [worktree("wtree-a", "proj-bramble", "csess-demoactive", "maipai/sort-the-notes-newest-first", { checkpoints: [{ id: "cp-9", at: "2026-12-20T10:00:00.000Z", label: "Before the sort", files: 2 }] }), ...WORKTREES.slice(1)];
beforeEach(() => { hub = fakeHub(true, undefined, WITH_CHECKPOINT); globalThis.fetch = hub.fetch; });
afterEach(() => { cleanup(); globalThis.fetch = original; });
const open = async () => {
  const v = renderAt(<Routes><Route path="/projects/:id" element={<ProjectDetailPage person={person()} />} /></Routes>, "/projects/proj-bramble");
  await waitFor(() => expect(v.getByRole("button", { name: "Checkpoint" })).toBeTruthy());
  return v;
};
const posted = (suffix: string) => hub.calls.find((c) => c.method === "POST" && c.path === `/api/code/projects/proj-bramble/worktrees/wtree-a/${suffix}`);

describe("Worktree actions", () => {
  test("Checkpoint posts to the worktree", async () => {
    const v = await open();
    fireEvent.click(v.getByRole("button", { name: "Checkpoint" }));
    await waitFor(() => expect(posted("checkpoints")).toBeTruthy());
  });

  test("Commit asks for a message and posts it", async () => {
    const v = await open();
    fireEvent.click(v.getByRole("button", { name: "Commit" }));
    fireEvent.change(await v.findByLabelText("Commit message"), { target: { value: "Sort notes newest first" } });
    fireEvent.click(v.getByRole("button", { name: "Commit changes" }));
    await waitFor(() => expect(posted("commit")?.body).toEqual({ message: "Sort notes newest first" }));
    expect(await v.findByText(/Committed abc1234/)).toBeTruthy();
  });

  test("Push asks to confirm before it sends anything, then posts confirm", async () => {
    const v = await open();
    fireEvent.click(v.getByRole("button", { name: "Push" }));
    expect(posted("push")).toBeUndefined();
    fireEvent.click(await v.findByRole("button", { name: "Push branch" }));
    await waitFor(() => expect(posted("push")?.body).toEqual({ confirm: true }));
  });

  test("Undo lists the checkpoints and sends the chosen one", async () => {
    const v = await open();
    fireEvent.click(v.getByRole("button", { name: "Undo to checkpoint" }));
    fireEvent.click(await v.findByRole("button", { name: /Before the sort/ }));
    expect(await v.findByText("1 later commit would be undone.")).toBeTruthy();
    expect(posted("undo")).toBeUndefined();
    fireEvent.click(v.getByRole("button", { name: "Go back" }));
    await waitFor(() => expect(posted("undo")?.body).toEqual({ checkpoint_id: "cp-9" }));
  });

  test("a worktree whose folder is gone has no actions", async () => {
    const v = renderAt(<Routes><Route path="/projects/:id" element={<ProjectDetailPage person={person()} />} /></Routes>, "/projects/proj-clover");
    await waitFor(() => expect(v.getByRole("region", { name: /^Worktrees/ }).textContent).toContain("maipai/add-a-dark-theme"));
    expect(v.queryByRole("button", { name: "Commit" })).toBeNull();
  });

  test("a refusal from the hub shows in its own words", async () => {
    hub.reply("POST /api/code/projects/proj-bramble/worktrees/wtree-a/commit", 409, { error: "There is nothing to commit." });
    const v = await open();
    fireEvent.click(v.getByRole("button", { name: "Commit" }));
    fireEvent.change(await v.findByLabelText("Commit message"), { target: { value: "x" } });
    fireEvent.click(v.getByRole("button", { name: "Commit changes" }));
    expect(await v.findByText("There is nothing to commit.")).toBeTruthy();
  });

  test("Clean up finished work posts cleanup and says what it removed and kept", async () => {
    const v = await open();
    fireEvent.click(v.getByRole("button", { name: "Clean up" }));
    await waitFor(() => expect(hub.calls.some((c) => c.method === "POST" && c.path === "/api/code/projects/proj-bramble/cleanup")).toBe(true));
    expect(await v.findByText(/Removed 1 finished worktree/)).toBeTruthy();
    expect(v.getByText(/Kept 1/)).toBeTruthy();
  });
});
