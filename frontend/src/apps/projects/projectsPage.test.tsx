import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ProjectsPage } from "./ProjectsPage";
import { resetAddedProjects } from "./projectsData";
import { hubAnswers, person, renderAt } from "./projectsTestKit";

const original = globalThis.fetch;
beforeEach(() => { globalThis.fetch = hubAnswers(); resetAddedProjects(); });
afterEach(() => { cleanup(); globalThis.fetch = original; });

describe("Projects page", () => {
  test("groups projects by computer and shows repo, branch, worktrees, sessions and last activity", async () => {
    const v = renderAt(<Routes><Route path="/projects" element={<ProjectsPage person={person()} />} /></Routes>, "/projects");
    await waitFor(() => expect(v.getByRole("heading", { name: "Indigo Studio" })).toBeTruthy());
    const notes = v.getByRole("link", { name: /bramble-notes/ });
    expect(notes.getAttribute("href")).toBe("/projects/pcdemoindigo01.bramble-notes");
    expect(notes.textContent).toContain("example/bramble-notes");
    expect(notes.textContent).toContain("main");
    expect(notes.textContent).toContain("1 worktree");
    expect(notes.textContent).toContain("1 session");
    expect(notes.textContent).toContain("3m");
    const site = v.getByRole("link", { name: /clover-site/ });
    expect(site.textContent).toContain("2 worktrees");
  });

  test("a project whose session waits on the person says so", async () => {
    const v = renderAt(<Routes><Route path="/projects" element={<ProjectsPage person={person()} />} /></Routes>, "/projects");
    await waitFor(() => expect(v.getByRole("link", { name: /bramble-notes/ })).toBeTruthy());
    expect(v.getByRole("link", { name: /bramble-notes/ }).textContent).toContain("Needs you");
  });
});
