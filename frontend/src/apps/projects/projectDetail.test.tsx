import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ProjectDetailPage } from "./ProjectDetailPage";
import { resetAddedProjects } from "./projectsData";
import { hubAnswers, person, renderAt } from "./projectsTestKit";

const original = globalThis.fetch;
beforeEach(() => { globalThis.fetch = hubAnswers(); resetAddedProjects(); });
afterEach(() => { cleanup(); globalThis.fetch = original; });

describe("Project detail", () => {
  test("lists the project's sessions and its worktrees", async () => {
    const v = renderAt(<Routes><Route path="/projects/:id" element={<ProjectDetailPage person={person()} />} /></Routes>, "/projects/pcdemoindigo01.clover-site");
    await waitFor(() => expect(v.getByRole("heading", { name: "clover-site" })).toBeTruthy());
    const sessions = v.getByRole("region", { name: /^Sessions/ });
    expect(sessions.textContent).toContain("Add a dark theme to the site header");
    expect(sessions.textContent).toContain("Move the contact form to the new mail host");
    expect(sessions.textContent).not.toContain("Sort the notes newest first");
    const trees = v.getByRole("region", { name: /^Worktrees/ });
    expect(trees.textContent).toContain("maipai/add-a-dark-theme-to-the-site-h");
    expect(trees.querySelectorAll("li").length).toBe(2);
    expect(v.getByRole("link", { name: /Add a dark theme/ }).getAttribute("href")).toBe("/apps/code/csess-demodone");
  });

  test("an unknown project says so and links back", async () => {
    const v = renderAt(<Routes><Route path="/projects/:id" element={<ProjectDetailPage person={person()} />} /></Routes>, "/projects/pcdemoindigo01.nope");
    await waitFor(() => expect(v.getByText("That project is not on this list.")).toBeTruthy());
    expect(v.getByRole("link", { name: "All projects" }).getAttribute("href")).toBe("/projects");
  });
});
