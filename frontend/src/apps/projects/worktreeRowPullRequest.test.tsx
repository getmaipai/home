// CODE-PR-06: a worktree whose session has a pull request shows a kit Badge with the state word, linking to it (https only); no pull request, no badge.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { WorktreeRow } from "./WorktreeRow";
import { fakeHub, renderAt, worktree } from "./projectsTestKit";
import type { ProjectWorktree } from "./projectsData";

const original = globalThis.fetch;
beforeEach(() => { globalThis.fetch = fakeHub().fetch; });
afterEach(() => { cleanup(); globalThis.fetch = original; });
const tree = (pullRequest: ProjectWorktree["pullRequest"]): ProjectWorktree => ({ ...worktree("wtree-a", "proj-bramble", "csess-demoactive", "maipai/sort-the-notes"), title: "Sort", sessionState: "idle", sessionChanges: null, pullRequest });
const row = (t: ProjectWorktree) => renderAt(<ul><WorktreeRow projectId="proj-bramble" tree={t} /></ul>, "/");

test("an open pull request shows its state word as a link to the git host", () => {
  const v = row(tree({ url: "https://git.example.com/o/r/pull/12", number: 12, draft: false, state: "open" }));
  const link = v.getByRole("link", { name: /Open/ });
  expect(link.getAttribute("href")).toBe("https://git.example.com/o/r/pull/12");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel") ?? "").toContain("noopener");
});

test("draft and merged have their own words; a non-https address is plain text; none shows nothing", () => {
  expect(row(tree({ url: "https://git.example.com/o/r/pull/12", number: 12, draft: true })).getByText("Draft")).toBeTruthy();
  cleanup();
  expect(row(tree({ url: "https://git.example.com/o/r/pull/12", number: 12, draft: false, state: "merged" })).getByText("Merged")).toBeTruthy();
  cleanup();
  const plain = row(tree({ url: "http://git.example.com/o/r/pull/12", number: 12, draft: false }));
  expect(plain.getByText("Open")).toBeTruthy();
  expect(plain.queryByRole("link", { name: /Open/ })).toBeNull();
  cleanup();
  const none = row(tree(null));
  expect(none.queryByText("Open")).toBeNull();
  expect(none.queryByText("Draft")).toBeNull();
});
