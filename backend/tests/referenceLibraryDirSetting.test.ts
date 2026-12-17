// DATA-LOCATION interim: saving `reference.library_dir` only repoints Home;
// nothing is moved yet, so the server refuses a new value unless every
// installed archive (*.zim files in the current referenceLibraryDir())
// already sits in the new folder with the same name and size. Temp dirs
// only, driven through the real person-facing write path (setValue) and
// the reset path (resetValue), the same shape ambientWriteGate.test.ts uses.
import { describe, expect, test, beforeEach } from "bun:test";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people as peopleTable } from "@/db/schema";
import { resetDb } from "./reset-db";
import { getHouseholdSettingValue, resetValue, setHouseholdSettingValue, setValue } from "@/lib/settings";
import { referenceLibraryDir } from "@/lib/kiwixSidecar";
import { defaultReferenceLibraryDir } from "@/lib/paths";
import type { PersonRow } from "@/types";

const KEY = "reference.library_dir";
const now = new Date().toISOString();

function owner(): PersonRow {
  db.insert(peopleTable).values({ id: "person-owneraaa", displayName: "sage", role: "owner", avatarSeed: "sage", source: "hub", createdAt: now, updatedAt: now, hlc: "1700000000000:0:testfix" } as never).run();
  return db.select().from(peopleTable).where(eq(peopleTable.id, "person-owneraaa")).get()! as PersonRow;
}

function makeDir(name: string): string {
  const dir = join(process.env.MAIPAI_DATA_DIR!, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeZim(dir: string, name: string, bytes: number): void {
  writeFileSync(join(dir, name), Buffer.alloc(bytes, 7));
}

beforeEach(() => {
  resetDb();
});

describe("reference.library_dir write path (interim move guard)", () => {
  test("accepts a new folder that already holds every installed archive with the same name and size", () => {
    const actor = owner();
    const current = makeDir("refguard-current");
    writeZim(current, "wiki.zim", 100);
    writeZim(current, "notes.zim", 50);
    setHouseholdSettingValue(KEY, current);
    const target = makeDir("refguard-target");
    writeZim(target, "wiki.zim", 100);
    writeZim(target, "notes.zim", 50);

    const result = setValue(actor, "household", KEY, target);
    expect(result.ok).toBe(true);
    expect(getHouseholdSettingValue(KEY)).toBe(target);
    expect(referenceLibraryDir()).toBe(target);
    // Nothing is moved or deleted: the old folder keeps its files.
    expect(statSync(join(current, "wiki.zim")).size).toBe(100);
    expect(statSync(join(current, "notes.zim")).size).toBe(50);
  });

  test("refuses when the new folder does not exist, and never creates it", () => {
    const actor = owner();
    const current = makeDir("refguard-missing-current");
    writeZim(current, "wiki.zim", 100);
    setHouseholdSettingValue(KEY, current);
    const target = join(process.env.MAIPAI_DATA_DIR!, "refguard-missing-target");
    expect(existsSync(target)).toBe(false);

    const result = setValue(actor, "household", KEY, target);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.error).toContain("does not exist");
      expect(result.error).toContain("keep the current folder");
    }
    expect(getHouseholdSettingValue(KEY)).toBe(current);
    expect(existsSync(target)).toBe(false);
  });

  test("refuses when an installed archive is missing or has a different size in the new folder", () => {
    const actor = owner();
    const current = makeDir("refguard-size-current");
    writeZim(current, "a.zim", 100);
    writeZim(current, "b.zim", 200);
    setHouseholdSettingValue(KEY, current);
    const target = makeDir("refguard-size-target");
    writeZim(target, "a.zim", 100);

    const missing = setValue(actor, "household", KEY, target);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("b.zim");

    writeZim(target, "b.zim", 150);
    const wrongSize = setValue(actor, "household", KEY, target);
    expect(wrongSize.ok).toBe(false);
    if (!wrongSize.ok) expect(wrongSize.error).toContain("b.zim");

    writeZim(target, "b.zim", 200);
    expect(setValue(actor, "household", KEY, target).ok).toBe(true);
  });

  test("empty means Home's own data folder and gets the same check", () => {
    const actor = owner();
    const current = makeDir("refguard-empty-current");
    writeZim(current, "wiki.zim", 123);
    setHouseholdSettingValue(KEY, current);
    rmSync(defaultReferenceLibraryDir, { recursive: true, force: true });

    const refused = setValue(actor, "household", KEY, "");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error).toContain("does not exist");
      expect(refused.error).toContain(defaultReferenceLibraryDir);
    }

    mkdirSync(defaultReferenceLibraryDir, { recursive: true });
    writeZim(defaultReferenceLibraryDir, "wiki.zim", 123);
    const accepted = setValue(actor, "household", KEY, "");
    expect(accepted.ok).toBe(true);
    expect(getHouseholdSettingValue(KEY)).toBe("");
    expect(referenceLibraryDir()).toBe(defaultReferenceLibraryDir);
  });

  test("with no installed archives any existing folder or empty is accepted", () => {
    const actor = owner();
    // Fresh database: the setting is unset and Home's own data folder may
    // not exist yet, so there are no installed archives to check against.
    rmSync(defaultReferenceLibraryDir, { recursive: true, force: true });
    const first = makeDir("refguard-none-first");
    expect(setValue(actor, "household", KEY, first).ok).toBe(true);
    const second = makeDir("refguard-none-second");
    expect(setValue(actor, "household", KEY, second).ok).toBe(true);
    // Empty resolves to Home's own data folder even when it does not exist.
    expect(setValue(actor, "household", KEY, "").ok).toBe(true);
    expect(getHouseholdSettingValue(KEY)).toBe("");
  });
});

describe("reference.library_dir reset path (interim move guard)", () => {
  test("resetting to the default checks Home's own data folder like any write", () => {
    const actor = owner();
    const current = makeDir("refguard-reset-current");
    writeZim(current, "books.zim", 77);
    setHouseholdSettingValue(KEY, current);
    rmSync(defaultReferenceLibraryDir, { recursive: true, force: true });

    const missingFolder = resetValue(actor, "household", KEY);
    expect(missingFolder.ok).toBe(false);
    if (!missingFolder.ok) expect(missingFolder.error).toContain("does not exist");
    expect(getHouseholdSettingValue(KEY)).toBe(current);

    mkdirSync(defaultReferenceLibraryDir, { recursive: true });
    const missingBook = resetValue(actor, "household", KEY);
    expect(missingBook.ok).toBe(false);
    if (!missingBook.ok) expect(missingBook.error).toContain("books.zim");

    writeZim(defaultReferenceLibraryDir, "books.zim", 77);
    const restored = resetValue(actor, "household", KEY);
    expect(restored.ok).toBe(true);
    expect(getHouseholdSettingValue(KEY)).toBe("");
    expect(referenceLibraryDir()).toBe(defaultReferenceLibraryDir);
    // The old folder keeps its files: a reset repoints, it never moves.
    expect(statSync(join(current, "books.zim")).size).toBe(77);
  });
});