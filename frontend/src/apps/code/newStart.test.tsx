import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { ProjectList, projectRows, recentProjectRows } from "./newStart";
import type { ComputerGroup } from "@/apps/projects/projectsData";

afterEach(cleanup);
const envs = [
  { id: "hub", name: "This Home", computer: "Home" },
  { id: "computer:pc1", name: "Studio", computer: "Indigo Studio", folders: ["bramble-notes", "clover-site"], online: true },
  { id: "computer:pc2", name: "Laptop", computer: "Laptop", folders: ["old"], online: false },
];

describe("the New screen", () => {
  test("projects come from paired computers that are online", () => {
    expect(projectRows(envs).map((r) => `${r.project}@${r.computer}`)).toEqual(["bramble-notes@Indigo Studio", "clover-site@Indigo Studio"]);
  });
  test("a person with no projects gets no list and no code word at all", () => {
    expect(render(<ProjectList rows={projectRows([envs[0]!])} />).container.textContent).toBe("");
  });
  test("the list names each project and its computer", () => {
    const text = render(<ProjectList rows={projectRows(envs)} />).container.textContent!;
    expect(text).toContain("Pick up in a project");
    expect(text).toContain("clover-site");
    expect(text).toContain("Indigo Studio");
  });
  test("a row gives the project name the full row width and puts the computer and branch on a line under it", () => {
    const view = render(<ProjectList rows={[{ key: "a", project: "bramble-notes", computer: "This computer", branch: "maipai/prepare-the-notes-release" }]} />);
    const content = view.container.querySelector('[data-slot="item-content"]')!;
    expect(content.querySelector('[data-slot="item-title"]')?.textContent).toBe("bramble-notes");
    expect(content.querySelector('[data-slot="item-description"]')?.textContent).toBe("This computer \u00b7 maipai/prepare-the-notes-release");
    expect(view.container.querySelector('[data-slot="item-actions"]')).toBeNull();
  });
  test("recent projects show the computer and the branch last worked on, newest first, at most three", () => {
    const project = (name: string, at: string | null, branch?: string) => ({ id: `pc1.${name}`, name, computerId: "pc1", kind: "repo", currentBranch: null, computerName: "Indigo Studio", repo: null, baseBranch: "main", worktrees: [], sessions: branch ? [{ id: "s", title: "t", state: "done", changes: null, lastActivityAt: at ?? "", branch }] : [], lastActivityAt: at });
    const groups = [{ id: "pc1", name: "Indigo Studio", projects: [project("old", "2026-12-01"), project("fresh", "2026-12-25", "fix/scroll"), project("mid", "2026-12-10"), project("never", null)] }] as unknown as ComputerGroup[];
    const rows = recentProjectRows(groups);
    expect(rows.map((r) => `${r.project}|${r.computer}|${r.branch}`)).toEqual(["fresh|Indigo Studio|fix/scroll", "mid|Indigo Studio|main", "old|Indigo Studio|main"]);
    expect(render(<ProjectList rows={rows} />).container.textContent).toContain("Indigo Studio \u00b7 fix/scroll");
  });
});

describe("the New screen and the on-screen keyboard", () => {
  test("it follows the visual viewport so the composer lifts above the keyboard", async () => {
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const { NewProjects } = await import("./newStart");
    const vv = Object.assign(new EventTarget(), { height: 812, offsetTop: 0 });
    Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 812, configurable: true });
    const view = render(<QueryClientProvider client={new QueryClient()}><NewProjects /></QueryClientProvider>);
    vv.height = 500;
    vv.dispatchEvent(new Event("resize"));
    expect(document.documentElement.style.getPropertyValue("--keyboard-inset")).toBe("312px");
    view.unmount();
    expect(document.documentElement.style.getPropertyValue("--keyboard-inset")).toBe("");
  });
});
