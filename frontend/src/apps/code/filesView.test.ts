import { describe, expect, test } from "bun:test";
import { changedNodes, filterNodes, leavesFolder, mentionText } from "./filesView";
import type { TreeEntry } from "./codeApi";

const tree: TreeEntry[] = [
  { path: "src", name: "src", depth: 0, kind: "folder" },
  { path: "src/app", name: "app", depth: 1, kind: "folder" },
  { path: "src/app/main.ts", name: "main.ts", depth: 2, kind: "file" },
  { path: "src/util.ts", name: "util.ts", depth: 1, kind: "file" },
  { path: "README.md", name: "README.md", depth: 0, kind: "file" },
];

describe("filter", () => {
  test("keeps matching files with their folders, ignoring case", () => {
    expect(filterNodes(tree, "MAIN").map((n) => n.path)).toEqual(["src", "src/app", "src/app/main.ts"]);
  });
  test("matches the path, not only the name", () => {
    expect(filterNodes(tree, "app/").map((n) => n.path)).toEqual(["src", "src/app", "src/app/main.ts"]);
  });
  test("an empty filter keeps everything, and no match keeps nothing", () => {
    expect(filterNodes(tree, "  ")).toEqual(tree);
    expect(filterNodes(tree, "zzz")).toEqual([]);
  });
});

describe("changed view", () => {
  test("lists the changed files as a tree with their line counts", () => {
    const nodes = changedNodes([{ path: "src/util.ts", additions: 3, deletions: 1, binary: false }], []);
    expect(nodes.map((n) => [n.path, n.kind, n.additions])).toEqual([["src", "folder", undefined], ["src/util.ts", "file", 3]]);
  });
  test("a file outside the folder keeps its full path instead of being shown as one inside", () => {
    const nodes = changedNodes([], ["/etc/hosts", "../secrets.txt"]);
    expect(nodes.map((n) => [n.path, n.name, n.depth])).toEqual([["../secrets.txt", "../secrets.txt", 0], ["/etc/hosts", "/etc/hosts", 0]]);
  });
});

test("outside paths and the words put in the composer", () => {
  expect(leavesFolder("/etc/hosts")).toBe(true);
  expect(leavesFolder("a/../../b")).toBe(true);
  expect(leavesFolder("src/..b.ts")).toBe(false);
  expect(mentionText("", "src/a.ts")).toBe("@src/a.ts ");
  expect(mentionText("look at", "src/a.ts")).toBe("look at @src/a.ts ");
  expect(mentionText("look at \n", "src/a.ts")).toBe("look at \n@src/a.ts ");
});

import { typedMention } from "./CodeThread";
test("the words after the last @ still being typed are what the folder is searched for", () => {
  expect(typedMention("look at @src/ne")).toBe("src/ne");
  expect(typedMention("@needle")).toBe("needle");
  expect(typedMention("mail a@b")).toBe("");
  expect(typedMention("@file done")).toBe("");
});
