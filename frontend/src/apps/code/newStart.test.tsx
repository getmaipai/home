import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { ProjectList, projectRows } from "./newStart";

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
});
