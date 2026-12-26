import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ProjectDetailPage } from "./ProjectDetailPage";
import { fakeHub, person, renderAt, type FakeHub } from "./projectsTestKit";

const original = globalThis.fetch;
let hub: FakeHub;
beforeEach(() => { hub = fakeHub(); globalThis.fetch = hub.fetch; });
afterEach(() => { cleanup(); globalThis.fetch = original; });
const at = (id: string) => renderAt(<Routes><Route path="/projects/:id" element={<ProjectDetailPage person={person()} />} /></Routes>, `/projects/${id}`);

describe("Project detail", () => {
  test("lists the project's sessions, its worktrees and its branches from the hub", async () => {
    const v = at("proj-clover");
    await waitFor(() => expect(v.getByRole("heading", { name: "clover-site" })).toBeTruthy());
    const sessions = v.getByRole("region", { name: /^Sessions/ });
    await waitFor(() => expect(sessions.textContent).toContain("Add a dark theme to the site header"));
    expect(sessions.textContent).toContain("Move the contact form to the new mail host");
    expect(sessions.textContent).not.toContain("Sort the notes newest first");
    const trees = v.getByRole("region", { name: /^Worktrees/ });
    expect(trees.textContent).toContain("maipai/add-a-dark-theme-to-the-site-h");
    expect(trees.querySelectorAll("li").length).toBe(2);
    expect(v.getByRole("link", { name: /Add a dark theme/ }).getAttribute("href")).toBe("/apps/code/csess-demodone");
    await waitFor(() => expect(v.getByRole("region", { name: /^Branches/ }).textContent).toContain("maipai/sort-the-notes-newest-first"));
  });

  test("a worktree whose folder exists shows its real changes; one without says its folder is gone", async () => {
    const v = at("proj-bramble");
    await waitFor(() => expect(v.getByRole("region", { name: /^Worktrees/ }).textContent).toContain("1 file changed"));
    expect(hub.calls.some((c) => c.method === "GET" && c.path === "/api/code/projects/proj-bramble/worktrees/wtree-a/changes")).toBe(true);
    const clover = at("proj-clover");
    await waitFor(() => expect(clover.getAllByText(/folder is not on this hub/i).length).toBeGreaterThan(0));
  });

  test("an unknown project says so and links back", async () => {
    const v = at("proj-nope");
    await waitFor(() => expect(v.getByText("That project is not on this list.")).toBeTruthy());
    expect(v.getByRole("link", { name: "All projects" }).getAttribute("href")).toBe("/projects");
  });
});
