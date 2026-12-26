// W1-D (C1, C4, C5): folded steps say what they hold, approvals never fold, each mode has one line of help, the footer names where it runs, a waiting message shows the person's words.
import { describe, expect, test } from "bun:test";
import { CODE_UNGROUPED, groupWords, modeHelp, queuedWords, runsInFacts } from "./codeTranscript";
import type { CodeSession } from "./codeApi";

const tools = (...names: string[]) => names.map((toolName) => ({ type: "tool-call", toolName }));

describe("groupWords", () => {
  test("counts reads, commands, writes and fetches in that order, first word capitalised", () => {
    expect(groupWords(tools("read", "read", "read", "read", "read", "read", "command", "command"))).toBe("Read 6 files, ran 2 commands");
    expect(groupWords(tools("command"))).toBe("Ran 1 command");
    expect(groupWords(tools("file_write", "read"))).toBe("Read 1 file, wrote 1 file");
    expect(groupWords(tools("fetch", "fetch"))).toBe("Fetched 2 pages");
  });
  test("counts search disclosures in a folded tool group", () => {
    expect(groupWords(tools("search", "search", "command"))).toBe("Searched 2 times, ran 1 command");
  });
  test("counts helpers in a folded tool group", () => {
    expect(groupWords(tools("subagent"))).toBe("Used 1 helper");
    expect(groupWords(tools("subagent", "subagent"))).toBe("Used 2 helpers");
  });
  test("parts that are not these tools are ignored; nothing countable gives undefined", () => {
    expect(groupWords([{ type: "text" }, ...tools("command")])).toBe("Ran 1 command");
    expect(groupWords([{ type: "text" }])).toBeUndefined();
    expect(groupWords(tools("plan"))).toBeUndefined();
  });
});

describe("what never folds", () => {
  test("approvals, stops, notices, plans and the files-changed strip stay outside every group", () => {
    for (const name of ["approval", "stopped", "notice", "plan", "changes", "question", "review", "file_write", "image", "attached", "helpers"]) expect(CODE_UNGROUPED).toContain(name);
    for (const name of ["command", "read", "fetch"]) expect(CODE_UNGROUPED).not.toContain(name);
  });
});

describe("mode help and the footer", () => {
  test("each mode has one line of help", () => {
    expect(modeHelp("ask")).toBe("Asks before it changes a file or runs a command.");
    expect(modeHelp("auto_edit")).toBe("Edits files and runs commands by itself.");
    expect(modeHelp("plan")).toBe("Reads and proposes a plan. Changes nothing.");
  });
  const session = (repo: CodeSession["repo"]) => ({ repo }) as CodeSession;
  test("the footer says where the session runs", () => {
    expect(runsInFacts(session({ kind: "none", base_branch: "main", work_branch: "w" }))).toEqual(["Runs in Scratch folder"]);
    expect(runsInFacts(session({ kind: "github", full_name: "willow/thermostat", base_branch: "main", work_branch: "code/fix" }))).toEqual(["Runs in willow/thermostat · code/fix"]);
  });
});

describe("queuedWords", () => {
  test("the person's own words on one line, cut at 80 characters with an ellipsis", () => {
    expect(queuedWords("then rename\nthe   file")).toBe("then rename the file");
    const long = "x".repeat(120);
    expect(queuedWords(long)).toBe(`${"x".repeat(79)}…`);
    expect(queuedWords("   ")).toBe("");
  });
});
