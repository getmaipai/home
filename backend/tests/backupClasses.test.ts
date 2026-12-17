// DATA-LOCATION-06: the backup's file set comes from the class list. Every
// class folder here is a throwaway temp folder; the live data is never read.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { runBackup, stageRestore, pendingRestore, cancelPendingRestore, applyPendingRestore } from "@/lib/backup";
import { OBJECTS_DIR, backupHolding, collectUnusedObjects, manifestNameFor, readManifest, type BackupManifest } from "@/lib/backupClasses";
import { decryptFile } from "@/lib/backupCrypto";
import { deleteBlocker } from "@/lib/moveControl";
import { getOrCreateHexKey } from "@/lib/keystore";
import { __setClassDirForTests, backupDir } from "@/lib/paths";

const COPIED = ["people-files", "cloned-voices", "projects"] as const;
const OVERRIDDEN = [...COPIED, "previews", "reference"];

let root: string;
let folders: Record<string, string>;

function files(dir: string, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (prefix === "" && (entry.name.startsWith(".maipai-") || entry.name === "maipai-folder.json")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, files(path, `${prefix}${entry.name}/`));
    else out[`${prefix}${entry.name}`] = readFileSync(path).toString("base64");
  }
  return out;
}

function objectFiles(): string[] {
  const dir = join(backupDir, OBJECTS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
}

function seed(): void {
  mkdirSync(join(folders["people-files"]!, "person-1", "2026"), { recursive: true });
  writeFileSync(join(folders["people-files"]!, "person-1", "2026", "photo.jpg"), randomBytes(5 * 1024 * 1024));
  writeFileSync(join(folders["people-files"]!, "person-1", "note.txt"), "a note");
  // The folder's identity marker belongs to the folder, never to a backup.
  writeFileSync(join(folders["people-files"]!, "maipai-folder.json"), '{"class":"people-files"}');
  mkdirSync(join(folders["cloned-voices"]!, "person-1"), { recursive: true });
  writeFileSync(join(folders["cloned-voices"]!, "person-1", "sample.wav"), randomBytes(64 * 1024));
  mkdirSync(join(folders.projects!, "run-1"), { recursive: true });
  writeFileSync(join(folders.projects!, "run-1", "index.html"), "<p>a project</p>");
  writeFileSync(join(folders.previews!, "thumb.webp"), "a thumbnail");
  writeFileSync(join(folders.reference!, "wiki.zim"), "an archive");
}

async function owner(): Promise<string> {
  const client = new TestClient();
  const res = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(res.status).toBeLessThan(300);
  return "person-123";
}

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
  cancelPendingRestore();
  if (existsSync(backupDir)) for (const f of readdirSync(backupDir)) rmSync(join(backupDir, f), { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "maipai-backup-classes-"));
  folders = {};
  for (const id of OVERRIDDEN) {
    folders[id] = join(root, id);
    mkdirSync(folders[id]!, { recursive: true });
    __setClassDirForTests(id, folders[id]!);
  }
});

afterEach(() => {
  for (const id of OVERRIDDEN) __setClassDirForTests(id, null);
  __setClassDirForTests("cloned-voices", null);
  if (existsSync(backupDir)) for (const f of readdirSync(backupDir)) rmSync(join(backupDir, f), { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

function manifestOf(filename: string): BackupManifest {
  const m = readManifest(backupDir, filename);
  if (!m) throw new Error("no manifest");
  return m;
}

describe("what a backup holds, by class", () => {
  test("copied classes are in it, kit and exclude classes are not, a library is listed", async () => {
    await owner();
    seed();
    const info = await runBackup();
    const m = manifestOf(info.filename);
    const byId = Object.fromEntries(m.classes.map((c) => [c.id, c]));
    for (const id of COPIED) expect(byId[id]).toMatchObject({ state: "included", path: folders[id] });
    expect(byId["people-files"]!.files!.map((f) => f.p).sort()).toEqual(["person-1/2026/photo.jpg", "person-1/note.txt"]);
    expect(byId.records).toMatchObject({ state: "included" });
    expect(byId.keys).toMatchObject({ state: "kit", path: null });
    expect(byId.keys!.files).toBeUndefined();
    expect(byId.packages).toMatchObject({ state: "deferred" });
    expect(byId.previews).toBeUndefined();
    expect(byId.reference).toMatchObject({ state: "listed", listed: [{ p: "wiki.zim", n: 10 }] });

    // One stored object per copied file, none for the library or excluded files.
    const objects = objectFiles();
    expect(objects.length).toBe(4);
    // Nothing in the archive is readable without the key, and no stored file is the backup key.
    const backupKey = getOrCreateHexKey("backup");
    for (const obj of objects) {
      expect(readFileSync(obj).includes(Buffer.from("a note"))).toBe(false);
      const out = join(root, "probe");
      await decryptFile(obj, out);
      expect(readFileSync(out, "utf8").includes(backupKey)).toBe(false);
    }
    const sealed = readFileSync(join(backupDir, manifestNameFor(info.filename)));
    expect(sealed.includes(Buffer.from("photo.jpg"))).toBe(false);
  });

  test("a second backup of unchanged folders stores nothing again", async () => {
    await owner();
    seed();
    await runBackup();
    const before = objectFiles().length;
    writeFileSync(join(folders.projects!, "run-1", "more.txt"), "one more");
    const second = await runBackup();
    expect(objectFiles().length).toBe(before + 1);
    expect(manifestOf(second.filename).classes.find((c) => c.id === "projects")!.files!.length).toBe(2);
  });
});

describe("restore, per class", () => {
  test("every copied class comes back as it was; what replaced it is set aside, not deleted", async () => {
    const personId = await owner();
    seed();
    const original = Object.fromEntries(COPIED.map((id) => [id, files(folders[id]!)]));
    const info = await runBackup();

    for (const id of COPIED) {
      writeFileSync(join(folders[id]!, "added-later.txt"), "after the backup");
      rmSync(join(folders[id]!, "person-1"), { recursive: true, force: true });
    }
    rmSync(join(folders.projects!, "run-1"), { recursive: true, force: true });

    const dir = mkdtempSync(join(tmpdir(), "maipai-apply-classes-"));
    try {
      const pending = await stageRestore(info.filename, personId, dir);
      expect(pending.classes?.map((c) => c.classId).sort()).toEqual([...COPIED].sort());
      // Staged only: the live folders are unchanged until the restart.
      expect(files(folders["people-files"]!)).toEqual({ "added-later.txt": Buffer.from("after the backup").toString("base64") });

      expect(applyPendingRestore(dir)).not.toBeNull();
      for (const id of COPIED) {
        expect(files(folders[id]!)).toEqual(original[id]!);
        const aside = readdirSync(folders[id]!).filter((n) => n.startsWith(".maipai-pre-restore-"));
        expect(aside.length).toBe(1);
        expect(readFileSync(join(folders[id]!, aside[0]!, "added-later.txt"), "utf8")).toBe("after the backup");
      }
      expect(readFileSync(join(folders["people-files"]!, "maipai-folder.json"), "utf8")).toContain("people-files");
      expect(existsSync(join(folders["people-files"]!, ".maipai-restore-pending"))).toBe(false);
      expect(pendingRestore(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a backup made before backups held files restores the database and leaves the folders alone", async () => {
    const personId = await owner();
    seed();
    const info = await runBackup();
    // An old-format backup is the database file alone.
    unlinkSync(join(backupDir, manifestNameFor(info.filename)));
    expect(readManifest(backupDir, info.filename)).toBeNull();
    writeFileSync(join(folders["people-files"]!, "added-later.txt"), "kept");

    const dir = mkdtempSync(join(tmpdir(), "maipai-apply-old-"));
    try {
      const pending = await stageRestore(info.filename, personId, dir);
      expect(pending.classes).toBeUndefined();
      expect(applyPendingRestore(dir)).not.toBeNull();
      expect(existsSync(join(dir, "hub.db"))).toBe(true);
      expect(readFileSync(join(folders["people-files"]!, "added-later.txt"), "utf8")).toBe("kept");
      expect(readdirSync(folders["people-files"]!).some((n) => n.startsWith(".maipai-"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The object sweep keeps going with a manifest-less backup beside it.
    expect(collectUnusedObjects(backupDir).skipped).toBeNull();
  });

  test("a damaged stored file stops the restore and stages nothing", async () => {
    const personId = await owner();
    seed();
    const info = await runBackup();
    const obj = objectFiles()[0]!;
    const bytes = readFileSync(obj);
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
    writeFileSync(obj, bytes);
    const dir = mkdtempSync(join(tmpdir(), "maipai-apply-bad-"));
    try {
      await expect(stageRestore(info.filename, personId, dir)).rejects.toThrow(/damaged|does not match/);
      expect(pendingRestore(dir)).toBeNull();
      for (const id of COPIED) expect(existsSync(join(folders[id]!, ".maipai-restore-pending"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a class folder that is not connected", () => {
  test("the backup still runs, says the class is missing, and holds the rest", async () => {
    await owner();
    seed();
    // Chosen by the location record but without its marker: its drive is away.
    __setClassDirForTests("cloned-voices", join(root, "unplugged"), true);
    const info = await runBackup();
    const m = manifestOf(info.filename);
    expect(m.classes.find((c) => c.id === "cloned-voices")).toMatchObject({ state: "missing", path: null });
    expect(m.classes.find((c) => c.id === "people-files")).toMatchObject({ state: "included" });
    expect(backupHolding(backupDir, "cloned-voices", new Date(0).toISOString(), join(root, "unplugged"))).toBeNull();
  });

  test("a restore into a folder that is not connected is refused before anything is staged", async () => {
    const personId = await owner();
    seed();
    const info = await runBackup();
    __setClassDirForTests("cloned-voices", join(root, "unplugged"), true);
    const dir = mkdtempSync(join(tmpdir(), "maipai-apply-unplugged-"));
    try {
      await expect(stageRestore(info.filename, personId, dir)).rejects.toThrow(/not connected/);
      expect(pendingRestore(dir)).toBeNull();
      expect(existsSync(join(folders["people-files"]!, ".maipai-restore-pending"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("deleting an old copy after a move", () => {
  const gate = { backupHolding: (classId: string, after: string, folder: string) => backupHolding(backupDir, classId, after, folder) };

  test("allowed only when a backup started after the move holds the class from its new folder", async () => {
    await owner();
    seed();
    const retiredBefore = new Date(Date.now() - 60_000).toISOString();
    const info = await runBackup();
    const retiredAfter = new Date(Date.now() + 60_000).toISOString();

    expect(deleteBlocker(gate, "people-files", retiredBefore, folders["people-files"]!)).toBeNull();
    // A backup from before the move, or of another folder, proves nothing.
    expect(deleteBlocker(gate, "people-files", retiredAfter, folders["people-files"]!)).toContain("Back up first");
    expect(deleteBlocker(gate, "people-files", retiredBefore, join(root, "elsewhere"))).toContain("Back up first");
    // Package data is not in backups yet.
    expect(deleteBlocker(gate, "packages", retiredBefore, join(root, "packages"))).toContain("Back up first");
    // Keys are never in a backup, so their old copy is never deleted by MaiPai.
    expect(deleteBlocker(gate, "keys", retiredBefore, join(root, "keys"))).toContain("never puts");
    // A rebuildable class needs no backup.
    expect(deleteBlocker(gate, "previews", retiredAfter, folders.previews!)).toBeNull();

    // The file date is not evidence: without its manifest the backup does not count.
    unlinkSync(join(backupDir, manifestNameFor(info.filename)));
    expect(deleteBlocker(gate, "people-files", retiredBefore, folders["people-files"]!)).toContain("Back up first");
    expect(deleteBlocker(gate, "records", retiredBefore, join(root, "records"))).toContain("Back up first");
  });
});

describe("stored files no backup needs", () => {
  test("go when their last backup goes; shared ones stay", async () => {
    await owner();
    seed();
    const first = await runBackup();
    writeFileSync(join(folders.projects!, "run-1", "index.html"), "<p>changed</p>");
    await runBackup();
    expect(objectFiles().length).toBe(5);
    unlinkSync(join(backupDir, first.filename));
    unlinkSync(join(backupDir, manifestNameFor(first.filename)));
    expect(collectUnusedObjects(backupDir)).toEqual({ deleted: 1, skipped: null });
    expect(objectFiles().length).toBe(4);
  });
});
