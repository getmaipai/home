// W1-C (N2): "New session here" starts a new session with the same folder, branch, mode and level. Written first; fails until newSessionHere.ts exists.
import { describe, expect, test } from "bun:test";
import { newSessionHereHref, startingChoicesFrom } from "./newSessionHere";
import type { CodeSession } from "./codeApi";

const session = (over: Partial<CodeSession>): CodeSession => ({
  id: "csess-aaaaaa", title: "Fix the thermostat", repo: { kind: "none", base_branch: "main", work_branch: "w" }, mode: "auto_edit", state: "idle", tier: "boost",
  changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-15T10:00:00Z", ...over,
});
const connections = [{ id: "gc-1", kind: "github" as const, status: "active" }, { id: "gc-2", kind: "gitea" as const, status: "active" }, { id: "gc-3", kind: "github" as const, status: "revoked" }];

describe("newSessionHere", () => {
  test("the link carries the session id and nothing else", () => {
    expect(newSessionHereHref("csess-aaaaaa")).toBe("/apps/code?like=csess-aaaaaa");
  });
  test("a scratch session gives scratch, with the same mode and level", () => {
    expect(startingChoicesFrom(session({}), connections)).toEqual({ mode: "auto_edit", tier: "boost", connectionId: "none", fullName: "", baseBranch: "main" });
  });
  test("a github session finds the person's active github connection and keeps the repository and base branch", () => {
    const s = session({ mode: "plan", repo: { kind: "github", full_name: "willow/thermostat", base_branch: "develop", work_branch: "w" } });
    expect(startingChoicesFrom(s, connections)).toEqual({ mode: "plan", tier: "boost", connectionId: "gc-1", fullName: "willow/thermostat", baseBranch: "develop" });
  });
  test("a repository whose connection is gone falls back to scratch", () => {
    const s = session({ repo: { kind: "github", full_name: "willow/thermostat", base_branch: "main", work_branch: "w" } });
    expect(startingChoicesFrom(s, [{ id: "gc-3", kind: "github", status: "revoked" }]).connectionId).toBe("none");
  });
  test("a missing session gives the plain defaults", () => {
    expect(startingChoicesFrom(undefined, connections)).toEqual({ mode: "ask", tier: undefined, connectionId: "none", fullName: "", baseBranch: "main" });
  });
});
