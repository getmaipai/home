// DATA-LOCATION-01d: a data folder whose drive is missing is never created
// again by anything, so nothing lands on the boot disk in its place.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { writeFolderMarker } from "@maipai/core/src/dataLocation";
import { ClassUnavailableError, makeDir, makeDirAsync } from "@/lib/classFolders";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { __setClassDirForTests } from "@/lib/paths";

const base = mkdtempSync(join(tmpdir(), "maipai-nocreate-"));
afterEach(() => {
  for (const cls of DATA_CLASSES) __setClassDirForTests(cls.id, null);
  rmSync(base, { recursive: true, force: true });
});

describe("a recorded class folder that is missing", () => {
  test("is never created, for any class", async () => {
    for (const cls of DATA_CLASSES) {
      const dir = join(base, "drive", cls.id);
      __setClassDirForTests(cls.id, dir, true);
      expect(() => makeDir(join(dir, "sub"), { recursive: true })).toThrow(ClassUnavailableError);
      expect(() => makeDir(dir, { recursive: true })).toThrow(ClassUnavailableError);
      await expect(makeDirAsync(join(dir, "sub"), { recursive: true })).rejects.toThrow(ClassUnavailableError);
      expect(existsSync(dir)).toBe(false);
      __setClassDirForTests(cls.id, null);
    }
  });

  test("an empty folder left where the drive was does not count: the marker must be there", () => {
    const dir = join(base, "models");
    makeDir(dir, { recursive: true });
    __setClassDirForTests("models", dir, true);
    expect(() => makeDir(join(dir, "sub"), { recursive: true })).toThrow(ClassUnavailableError);
    writeFolderMarker(dir, { product: "home", class: "models", householdFolderId: "01J9ZZZZZZZZZZZZZZZZZZZZZZ", generation: 1 });
    makeDir(join(dir, "sub"), { recursive: true });
    expect(existsSync(join(dir, "sub"))).toBe(true);
  });
});

test("nothing in src creates a folder except through lib/classFolders", () => {
  const src = join(import.meta.dir, "..", "src");
  // These run before or beside the class folders: the machine lock, the boot's own setup.
  const allowed = new Set(["lib/classFolders.ts", "lib/instanceLock.ts", "lib/dataRecord.ts"]);
  const offenders: string[] = [];
  for (const file of new Bun.Glob("**/*.ts").scanSync(src)) {
    if (file.endsWith(".test.ts") || allowed.has(relative(src, join(src, file)))) continue;
    if (/(\bmkdirSync|\bensureDataDir|\bmkdir)\s*\(/.test(readFileSync(join(src, file), "utf8"))) offenders.push(file);
  }
  expect(offenders).toEqual([]);
});

test("no file in src hand-joins another class's folder under the records folder", () => {
  const src = join(import.meta.dir, "..", "src");
  const firsts = [...new Set(DATA_CLASSES.map((cls) => cls.default.subpath.split("/")[0]!).filter(Boolean))];
  const pattern = new RegExp(`(?:join|resolve)\\(dataDir,\\s*"(?:${firsts.join("|")})"`);
  const offenders: string[] = [];
  for (const file of new Bun.Glob("**/*.ts").scanSync(src)) {
    if (!file.endsWith(".test.ts") && pattern.test(readFileSync(join(src, file), "utf8"))) offenders.push(file);
  }
  expect(offenders).toEqual([]);
});

test("a missing keys folder never reaches the keystore", async () => {
  const dir = join(base, "drive", "keys");
  __setClassDirForTests("keys", dir, true);
  const { getOrCreateHexKey } = await import("@/lib/keystore");
  expect(() => getOrCreateHexKey("replacement_key", 32)).toThrow(ClassUnavailableError);
  expect(existsSync(dir)).toBe(false);
});
