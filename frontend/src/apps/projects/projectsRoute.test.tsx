import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ProjectsRoutes } from "./ProjectsRoutes";
import { fakeHub, person, renderAt } from "./projectsTestKit";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });
const tree = () => <Routes><Route path="/" element={<p>Home screen</p>} /><Route path="/projects/*" element={<ProjectsRoutes person={person()} />} /></Routes>;

describe("Projects routes", () => {
  test("/projects and /projects/:id open for a person with coding on", async () => {
    globalThis.fetch = fakeHub(true).fetch;
    const v = renderAt(tree(), "/projects");
    await waitFor(() => expect(v.getByRole("heading", { name: "Projects" })).toBeTruthy());
    cleanup();
    const w = renderAt(tree(), "/projects/proj-bramble");
    await waitFor(() => expect(w.getByRole("heading", { name: "bramble-notes" })).toBeTruthy());
  });

  test("a person with coding off lands on home and sees no project words", async () => {
    globalThis.fetch = fakeHub(false).fetch;
    const v = renderAt(tree(), "/projects");
    await waitFor(() => expect(v.getByText("Home screen")).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/project|worktree|branch/i);
  });
});
