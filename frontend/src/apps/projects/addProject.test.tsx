import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ProjectsPage } from "./ProjectsPage";
import { resetAddedProjects } from "./projectsData";
import { hubAnswers, person, renderAt } from "./projectsTestKit";

const original = globalThis.fetch;
beforeEach(() => { globalThis.fetch = hubAnswers(); resetAddedProjects(); });
afterEach(() => { cleanup(); globalThis.fetch = original; });

describe("Add or clone a project", () => {
  test("cloning a repository adds it to its computer as not connected yet", async () => {
    const v = renderAt(<Routes><Route path="/projects" element={<ProjectsPage person={person()} />} /></Routes>, "/projects");
    await waitFor(() => expect(v.getByRole("button", { name: "Add project" })).toBeTruthy());
    fireEvent.click(v.getByRole("button", { name: "Add project" }));
    fireEvent.mouseDown(await v.findByRole("tab", { name: "Clone a repository" }));
    fireEvent.change(v.getByLabelText("Repository address"), { target: { value: "https://github.com/example/garden-log.git" } });
    fireEvent.change(v.getByLabelText("Folder name"), { target: { value: "garden-log" } });
    fireEvent.click(v.getByRole("button", { name: "Clone project" }));
    const row = await v.findByRole("link", { name: /garden-log/ });
    expect(row.textContent).toContain("example/garden-log");
    expect(row.textContent).toContain("Not connected yet");
  });

  test("the form asks for a folder name before it adds anything", async () => {
    const v = renderAt(<Routes><Route path="/projects" element={<ProjectsPage person={person()} />} /></Routes>, "/projects");
    fireEvent.click(await v.findByRole("button", { name: "Add project" }));
    expect((v.getByRole("button", { name: "Add folder" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
