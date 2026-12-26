// The temporary file store (lib/codingLocalOrphanFileStore.ts): its five functions follow the table's rules. Deleted together with the file when lib/codingSandboxEnds lands.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as store from "@/lib/codingLocalOrphanFileStore";

let dir = ""; let file = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "owed-")); file = join(dir, "ends.json"); store.__setOwedFileForTests(file); });
afterEach(() => { store.__setOwedFileForTests(null); rmSync(dir, { recursive: true, force: true }); });

describe("the file store follows the table's rules", () => {
  test("owe is an upsert that keeps its first time and attempts; destroy wins; stop never replaces destroy", () => {
    store.owe("csess-aaaaaa", "stop"); const first = store.owedFor("csess-aaaaaa")!;
    expect(first).toMatchObject({ action: "stop", attempts: 0 });
    store.failed("csess-aaaaaa", "stop", "unavailable"); store.owe("csess-aaaaaa", "stop");
    expect(store.owedFor("csess-aaaaaa")).toMatchObject({ action: "stop", attempts: 1, since: first.since });
    store.owe("csess-aaaaaa", "destroy"); expect(store.owedFor("csess-aaaaaa")!.action).toBe("destroy");
    store.owe("csess-aaaaaa", "stop"); expect(store.owedFor("csess-aaaaaa")!.action).toBe("destroy");
    expect(store.owed()).toHaveLength(1);
  });
  test("settled deletes only on an action match", () => {
    store.owe("csess-aaaaaa", "destroy"); store.settled("csess-aaaaaa", "stop"); expect(store.owedFor("csess-aaaaaa")).not.toBeNull();
    store.settled("csess-aaaaaa", "destroy"); expect(store.owedFor("csess-aaaaaa")).toBeNull(); expect(store.owed()).toEqual([]);
  });
  test("failed counts attempts for a matching action only, and keeps a short code with no odd characters", () => {
    store.owe("csess-aaaaaa", "stop"); store.failed("csess-aaaaaa", "destroy", "x"); expect(store.owedFor("csess-aaaaaa")!.attempts).toBe(0);
    store.failed("csess-aaaaaa", "stop", "a b/c\n".repeat(30)); expect(store.owedFor("csess-aaaaaa")!.attempts).toBe(1);
    expect(JSON.parse(readFileSync(file, "utf8"))[0].code).toMatch(/^[A-Za-z0-9_]{1,40}$/);
  });
  test("the rows survive a new reader (a restart) and a damaged file reads as nothing owed", () => {
    store.owe("csess-aaaaaa", "stop"); store.owe("csess-bbbbbb", "destroy");
    expect(store.owed().map((r) => r.sessionId).sort()).toEqual(["csess-aaaaaa", "csess-bbbbbb"]);
    writeFileSync(file, "{not json"); expect(store.owed()).toEqual([]);
  });
});
