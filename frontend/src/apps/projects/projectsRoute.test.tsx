import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ProjectsRoutes } from "./ProjectsRoutes";
import { resetAddedProjects } from "./projectsData";
import { hubAnswers, person, renderAt } from "./projectsTestKit";

const original = globalThis.fetch;
beforeEach(() => { resetAddedProjects(); });
afterEach(() => { cleanup(); globalThis.fetch = original; });
const tree = () => <Routes><Route path="/" element={<p>Home screen</p>} /><Route path="/projects/*" element={<ProjectsRoutes person={person()} />} /></Routes>;

describe("Projects routes", () => {
  test("/projects and /projects/:id open for a person with coding on", async () => {
    globalThis.fetch = hubAnswers(true);
    const v = renderAt(tree(), "/projects");
    await waitFor(() => expect(v.getByRole("heading", { name: "Projects" })).toBeTruthy());
    cleanup();
    const w = renderAt(tree(), "/projects/pcdemoindigo01.bramble-notes");
    await waitFor(() => expect(w.getByRole("heading", { name: "bramble-notes" })).toBeTruthy());
  });

  test("a person with coding off lands on home and sees no project words", async () => {
    globalThis.fetch = hubAnswers(false);
    const v = renderAt(tree(), "/projects");
    await waitFor(() => expect(v.getByText("Home screen")).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/project|worktree|branch/i);
  });
});
