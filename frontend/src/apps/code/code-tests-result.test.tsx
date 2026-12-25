// CODE-02 (display half): the test run the harness stamped on the session is read in the Changes tab, not only held in the wire.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ChangesTab } from "./SessionTabs";
import type { CodeSession } from "./codeApi";

const realFetch = globalThis.fetch;
const sessionWith = (tests: CodeSession["tests"]): CodeSession => ({
  id: "csess-abc123", title: "Fix the thermostat", mode: "ask", state: "idle", changes: { files: 1, additions: 1, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z",
  repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, tests,
});
beforeEach(() => { globalThis.fetch = mock(() => Promise.resolve(Response.json({ available: true, files: [], diff: "", truncated: false }))) as unknown as typeof fetch; });
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const open = (tests: CodeSession["tests"]) => renderWithQueryClient(<ChangesTab session={sessionWith(tests)} activity={{ commands: [], files: [], plan: null }} context={undefined} busy={false} onUndo={() => {}} onPush={() => {}} onPullRequest={() => {}} />);

describe("the test result in the Changes tab", () => {
  test("a passing run reads as passed with its summary and command", async () => {
    const v = open({ exit: 0, summary: "12 passed", command: "bun test" });
    expect(await v.findByText("Tests passed")).toBeInTheDocument();
    expect(v.getByText("12 passed")).toBeInTheDocument();
    expect(v.getByText("bun test")).toBeInTheDocument();
  });
  test("a failing run reads as failed", async () => {
    const v = open({ exit: 1, summary: "2 failed | 10 passed", command: "bun test" });
    expect(await v.findByText("Tests failed")).toBeInTheDocument();
    expect(v.getByText("2 failed | 10 passed")).toBeInTheDocument();
  });
  test("no run yet shows no test block", async () => {
    const v = open(null);
    await v.findByText("Changes");
    expect(v.queryByText(/Tests (passed|failed)/)).toBeNull();
  });
});
