import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { ProjectsPage } from "./ProjectsPage";
import { fakeHub, person, renderAt, type FakeHub } from "./projectsTestKit";

const original = globalThis.fetch;
let hub: FakeHub;
beforeEach(() => { hub = fakeHub(); globalThis.fetch = hub.fetch; });
afterEach(() => { cleanup(); globalThis.fetch = original; });
const page = () => renderAt(<Routes><Route path="/projects" element={<ProjectsPage person={person()} />} /></Routes>, "/projects");

describe("Add or clone a project", () => {
  test("cloning a repository posts the address to the hub and lists the new project", async () => {
    const v = page();
    fireEvent.click(await v.findByRole("button", { name: "Add project" }));
    fireEvent.mouseDown(await v.findByRole("tab", { name: "Clone a repository" }));
    fireEvent.change(v.getByLabelText("Repository address"), { target: { value: "https://github.com/example/garden-log.git" } });
    fireEvent.change(v.getByLabelText("Folder name (optional)"), { target: { value: "garden-log" } });
    fireEvent.click(v.getByRole("button", { name: "Clone project" }));
    const row = await v.findByRole("link", { name: /garden-log/ });
    expect(row).toBeTruthy();
    const post = hub.calls.find((c) => c.method === "POST" && c.path === "/api/code/projects/clone");
    expect(post?.body).toEqual({ url: "https://github.com/example/garden-log.git", name: "garden-log" });
  });

  test("adding a folder posts its path, starting version history only when asked", async () => {
    const v = page();
    fireEvent.click(await v.findByRole("button", { name: "Add project" }));
    fireEvent.change(await v.findByLabelText("Folder in your projects folder"), { target: { value: "garden-log" } });
    fireEvent.click(v.getByRole("checkbox", { name: /Start version history/ }));
    fireEvent.click(v.getByRole("button", { name: "Add folder" }));
    await waitFor(() => expect(hub.calls.some((c) => c.method === "POST" && c.path === "/api/code/projects")).toBe(true));
    expect(hub.calls.find((c) => c.method === "POST" && c.path === "/api/code/projects")?.body).toEqual({ path: "garden-log", init: true });
    expect(await v.findByRole("link", { name: /garden-log/ })).toBeTruthy();
  });

  test("the hub's refusal is shown in the form in its own words and the form stays open", async () => {
    hub.reply("POST /api/code/projects", 409, { error: "That folder is already a project. Open it from your project list." });
    const v = page();
    fireEvent.click(await v.findByRole("button", { name: "Add project" }));
    fireEvent.change(await v.findByLabelText("Folder in your projects folder"), { target: { value: "bramble-notes" } });
    fireEvent.click(v.getByRole("button", { name: "Add folder" }));
    expect(await v.findByText("That folder is already a project. Open it from your project list.")).toBeTruthy();
    expect(v.getByLabelText("Folder in your projects folder")).toBeTruthy();
  });

  test("the form asks for a folder before it adds anything", async () => {
    const v = page();
    fireEvent.click(await v.findByRole("button", { name: "Add project" }));
    expect((v.getByRole("button", { name: "Add folder" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
