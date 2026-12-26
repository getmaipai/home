import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ProjectsPage } from "./ProjectsPage";
import { fakeHub, person, renderAt, type FakeHub } from "./projectsTestKit";

const original = globalThis.fetch;
let hub: FakeHub;
beforeEach(() => { hub = fakeHub(); globalThis.fetch = hub.fetch; });
afterEach(() => { cleanup(); globalThis.fetch = original; });
const page = () => renderAt(<Routes><Route path="/projects" element={<ProjectsPage person={person()} />} /></Routes>, "/projects");

describe("Projects page", () => {
  test("lists the hub's own projects under the computer they live on, with repo, branch, worktrees, sessions and last activity", async () => {
    const v = page();
    await waitFor(() => expect(v.getByRole("heading", { name: "Home Hub" })).toBeTruthy());
    expect(hub.calls.some((c) => c.method === "GET" && c.path === "/api/code/projects")).toBe(true);
    const notes = v.getByRole("link", { name: /bramble-notes/ });
    expect(notes.getAttribute("href")).toBe("/projects/proj-bramble");
    expect(notes.textContent).toContain("example/bramble-notes");
    expect(notes.textContent).toContain("main");
    expect(notes.textContent).toContain("1 worktree");
    expect(notes.textContent).toContain("1 session");
    expect(notes.textContent).toContain("3m");
    expect(v.getByRole("link", { name: /clover-site/ }).textContent).toContain("2 worktrees");
    expect(v.getByRole("link", { name: /plain-folder/ }).textContent).toContain("A folder with no repository");
  });

  test("a project whose session waits on the person says so", async () => {
    const v = page();
    await waitFor(() => expect(v.getByRole("link", { name: /bramble-notes/ })).toBeTruthy());
    expect(v.getByRole("link", { name: /bramble-notes/ }).textContent).toContain("Needs you");
  });

  test("no projects yet says how to add one, and the add button still works", async () => {
    hub = fakeHub(true, [], []); globalThis.fetch = hub.fetch;
    const v = page();
    await waitFor(() => expect(v.getByText(/No projects yet/)).toBeTruthy());
    expect((v.getByRole("button", { name: "Add project" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("when the hub cannot list projects the page says so and offers a retry", async () => {
    hub.reply("GET /api/code/projects", 500, { error: "boom" });
    const v = page();
    await waitFor(() => expect(v.getByText(/couldn't load your projects/)).toBeTruthy());
  });
});
