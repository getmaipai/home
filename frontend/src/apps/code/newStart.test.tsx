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
  test("recent projects show the computer and the branch last worked on, newest first, at most three", () => {
    const project = (name: string, at: string | null, branch?: string) => ({ id: `pc1.${name}`, name, computerId: "pc1", computerName: "Indigo Studio", online: true, repo: null, baseBranch: "main", worktrees: [], sessions: branch ? [{ id: "s", title: "t", state: "done", changes: null, lastActivityAt: at ?? "", branch }] : [], lastActivityAt: at, pending: false });
    const groups = [{ id: "pc1", name: "Indigo Studio", online: true, projects: [project("old", "2026-12-01"), project("fresh", "2026-12-25", "fix/scroll"), project("mid", "2026-12-10"), project("never", null)] }, { id: "pc2", name: "Laptop", online: false, projects: [project("away", "2026-12-26")] }] as unknown as ComputerGroup[];
    const rows = recentProjectRows(groups);
    expect(rows.map((r) => `${r.project}|${r.computer}|${r.branch}`)).toEqual(["fresh|Indigo Studio|fix/scroll", "mid|Indigo Studio|main", "old|Indigo Studio|main"]);
    expect(render(<ProjectList rows={rows} />).container.textContent).toContain("Indigo Studio \u00b7 fix/scroll");
  });
});
