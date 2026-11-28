import { describe, expect, test } from "bun:test";
import { decideSave, decideUndo, type SaveRequest, type UndoRequest } from "@/lib/workspace/saveDecision";

const base: SaveRequest = {
  sessionId: "s1",
  folderId: "f1",
  ownWorkspace: false,
  ageBand: "adult",
  grants: [{ sessionId: "s1", folderId: "f1", revoked: false, expired: false }],
  startingVersion: "v1",
  currentVersion: "v1",
};

describe("decideSave", () => {
  test("a save inside the session's own workspace writes with no grant and no version clash", () => {
    expect(decideSave({ ...base, ownWorkspace: true, grants: [], currentVersion: "v9" })).toEqual({ kind: "write" });
  });
  test("a shared folder with a matching grant and an unchanged version writes", () => {
    expect(decideSave(base)).toEqual({ kind: "write" });
  });
  test("a new file (no current version, no starting version) writes", () => {
    expect(decideSave({ ...base, startingVersion: null, currentVersion: null })).toEqual({ kind: "write" });
  });
  test("a shared folder with no grant is read-only", () => {
    expect(decideSave({ ...base, grants: [] })).toEqual({ kind: "deny", reason: "read-only" });
  });
  test("a grant for another session or another folder does not count", () => {
    expect(decideSave({ ...base, grants: [{ sessionId: "s2", folderId: "f1", revoked: false, expired: false }] })).toEqual({ kind: "deny", reason: "read-only" });
    expect(decideSave({ ...base, grants: [{ sessionId: "s1", folderId: "f2", revoked: false, expired: false }] })).toEqual({ kind: "deny", reason: "read-only" });
  });
  test("a revoked or expired grant fails closed", () => {
    expect(decideSave({ ...base, grants: [{ sessionId: "s1", folderId: "f1", revoked: true, expired: false }] })).toEqual({ kind: "deny", reason: "read-only" });
    expect(decideSave({ ...base, grants: [{ sessionId: "s1", folderId: "f1", revoked: false, expired: true }] })).toEqual({ kind: "deny", reason: "read-only" });
  });
  test("a child or teen context never gets a write grant, even with a grant record", () => {
    expect(decideSave({ ...base, ageBand: "child" })).toEqual({ kind: "deny", reason: "age-band" });
    expect(decideSave({ ...base, ageBand: "teen" })).toEqual({ kind: "deny", reason: "age-band" });
  });
  test("the age band outranks the own workspace for a child session writing to a shared folder, but not inside its own workspace", () => {
    expect(decideSave({ ...base, ownWorkspace: true, ageBand: "child", grants: [] })).toEqual({ kind: "write" });
  });
  test("a changed file keeps both versions and never overwrites", () => {
    expect(decideSave({ ...base, currentVersion: "v2" })).toEqual({ kind: "keep-both", reason: "version-changed" });
  });
  test("a file that was deleted since the session read it keeps the session's copy", () => {
    expect(decideSave({ ...base, currentVersion: null })).toEqual({ kind: "keep-both", reason: "version-changed" });
  });
  test("a file created by someone else while the session thought it was new keeps both", () => {
    expect(decideSave({ ...base, startingVersion: null, currentVersion: "v5" })).toEqual({ kind: "keep-both", reason: "version-changed" });
  });
  test("the decision never returns an overwrite kind for any input combination", () => {
    for (const startingVersion of [null, "v1", "v2"]) for (const currentVersion of [null, "v1", "v2"]) for (const ownWorkspace of [true, false]) {
      const result = decideSave({ ...base, ownWorkspace, startingVersion, currentVersion });
      expect(["write", "keep-both", "deny"]).toContain(result.kind);
    }
  });
});

const undoBase: UndoRequest = { sessionId: "s1", change: { sessionId: "s1", path: "a.txt", resultVersion: "v2" }, currentVersion: "v2" };

describe("decideUndo", () => {
  test("a session may undo its own latest change", () => {
    expect(decideUndo(undoBase)).toEqual({ kind: "undo" });
  });
  test("a session may not undo another session's change", () => {
    expect(decideUndo({ ...undoBase, change: { ...undoBase.change, sessionId: "s2" } })).toEqual({ kind: "deny", reason: "not-your-change" });
  });
  test("an undo never runs over a newer edit by anyone", () => {
    expect(decideUndo({ ...undoBase, currentVersion: "v3" })).toEqual({ kind: "deny", reason: "newer-edit" });
  });
  test("a file already gone cannot be undone over", () => {
    expect(decideUndo({ ...undoBase, currentVersion: null })).toEqual({ kind: "deny", reason: "newer-edit" });
  });
});
