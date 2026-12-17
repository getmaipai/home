// DATA-LOCATION-02b part 1: the move engine for a stopped hub. Every case runs
// in its own temp folder, so nothing here depends on this checkout's data or on
// this account's real location record. The household is built the way adoption
// builds it: every class marked at generation 1, then a record listing them.
// Temp folders all sit on one volume, so a copy across drives is forced with
// the `sameVolume` seam.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import {
  checkFolderMarker,
  readDataLocation,
  readFolderMarker,
  writeDataLocation,
  type DataLocation,
} from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { locateClass, resolveLocations, type BootLocations } from "@/lib/dataRecord";
import { deleteOldCopy, preflightMove, recoverMove, runMove, stagingPath, type MoveFaultPoint } from "@/lib/dataMove";

const HOUSEHOLD = "01J9ZZZZZZZZZZZZZZZZZZZZZZ";
const OTHER_MOVE = "01J9YYYYYYYYYYYYYYYYYYYYYY";
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** Every pair of folders counts as two drives, so the move copies. */
const acrossDrives = { sameVolume: () => false };

function base(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `data-move-${name}-`));
  dirs.push(dir);
  return dir;
}

/** A checkout whose root is a temp folder, with its record beside it. The
 * preload points MAIPAI_DATA_LOCATION_PATH at one shared file for the whole
 * run, so each fixture overrides it in its own env: two fixtures in one file
 * would otherwise overwrite each other's record. */
function checkout(name: string) {
  const root = base(name);
  const repo = join(root, "repo");
  mkdirSync(join(root, "account"), { recursive: true });
  mkdirSync(repo, { recursive: true });
  const recordPath = join(root, "account", "data-location.json");
  const locations: BootLocations = {
    env: { MAIPAI_DATA_LOCATION_PATH: recordPath },
    repoRoot: repo,
    defaultRoot: join(repo, "data"),
    recordPath,
    record: null,
  };
  return { root, repo, locations };
}

type Checkout = ReturnType<typeof checkout>;

/** Marks every class folder and writes the record, as adoption does. */
function adopt(c: Checkout, overrides: DataLocation["classes"] = {}): DataLocation {
  const record: DataLocation = {
    schema: 2,
    productRoot: c.repo,
    householdFolderId: HOUSEHOLD,
    root: { path: c.locations.defaultRoot },
    classes: { ...Object.fromEntries(DATA_CLASSES.map((cls) => [cls.id, { path: null, generation: 1 }])), ...overrides },
    writtenAt: new Date().toISOString(),
    writtenBy: "adopt",
    move: null,
  };
  c.locations.record = record;
  for (const cls of DATA_CLASSES) {
    const folder = locateClass(c.locations, cls.id).path;
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "maipai-folder.json"),
      `${JSON.stringify({ schema: 1, product: "home", class: cls.id, householdFolderId: HOUSEHOLD, generation: 1, createdAt: new Date().toISOString(), note: `class ${cls.id}` }, null, 2)}\n`,
    );
  }
  writeFileSync(c.locations.recordPath, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

function reload(c: Checkout): BootLocations {
  return resolveLocations({ env: c.locations.env, repoRoot: c.repo });
}

function recordOf(c: Checkout): DataLocation {
  return readDataLocation(c.locations.recordPath)!;
}

/** What the first boot on the new folders does when it proves the move
 * (step 8, part 2 of this item): every step becomes `healthy`. */
function markHealthy(c: Checkout): void {
  const record = recordOf(c);
  for (const step of record.move?.steps ?? []) step.state = "healthy";
  writeDataLocation(c.locations.recordPath, record, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
}

/** True when the folder is the class's one live folder by the record on disk. */
function isLive(c: Checkout, classId: string, folder: string): boolean {
  const record = recordOf(c);
  return checkFolderMarker(folder, { class: classId, householdFolderId: HOUSEHOLD, generation: record.classes[classId]?.generation ?? 1 }).ok;
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

const MARKER_NAME = "maipai-folder.json";

/** Every file under `dir` as relative path -> sha256. Directories are listed
 * too, with an empty hash: a move has to keep the folder shape, not only the
 * files. The class marker is left out because the move rewrites it. */
function tree(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const full = join(folder, name);
      if (name === MARKER_NAME) continue;
      if (statSync(full).isDirectory()) {
        found[full.slice(dir.length + 1)] = "";
        walk(full);
      } else found[full.slice(dir.length + 1)] = sha256(full);
    }
  };
  walk(dir);
  return found;
}

function seed(folder: string, files: Record<string, string>): void {
  for (const [name, body] of Object.entries(files)) {
    const full = join(folder, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
}

/** Every folder under `root` whose marker says it is a live (unretired)
 * folder of `classId`. */
function liveFolders(root: string, classId: string): string[] {
  const live: string[] = [];
  const scan = (folder: string): void => {
    if (!existsSync(folder)) return;
    for (const name of readdirSync(folder)) {
      const full = join(folder, name);
      if (!statSync(full).isDirectory()) continue;
      const marker = readFolderMarker(full);
      if (marker?.class === classId && !marker.retired) live.push(full);
      scan(full);
    }
  };
  scan(root);
  return live;
}

describe("preflight", () => {
  test("reports each class's size, source and target", () => {
    const c = checkout("preflight-ok");
    adopt(c);
    seed(locateClass(c.locations, "people-files").path, { "sage/photo.txt": "a photo".repeat(50) });
    const target = join(c.root, "mirror", "people");
    const result = preflightMove({ locations: c.locations, moves: [{ classId: "people-files", to: target }] });
    expect(result.ok).toBe(true);
    expect(result.sizes).toHaveLength(1);
    expect(result.sizes[0]).toMatchObject({ classId: "people-files", from: locateClass(c.locations, "people-files").path, to: target });
    expect(result.sizes[0]!.bytes).toBeGreaterThan(0);
  });

  test("refuses a target that already holds something", () => {
    const c = checkout("preflight-held");
    adopt(c);
    const target = join(c.root, "mirror", "people");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "leftover.txt"), "someone else's file");
    const result = preflightMove({ locations: c.locations, moves: [{ classId: "people-files", to: target }] });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("leftover.txt");
  });

  test("refuses a target that holds only a marker, which is not empty", () => {
    const c = checkout("preflight-marker-only");
    adopt(c);
    const target = join(c.root, "mirror", "people");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, MARKER_NAME), "{}");
    const result = preflightMove({ locations: c.locations, moves: [{ classId: "people-files", to: target }] });
    expect(result.ok).toBe(false);
  });

  test("refuses a missing source folder", () => {
    const c = checkout("preflight-missing");
    adopt(c);
    rmSync(locateClass(c.locations, "models").path, { recursive: true, force: true });
    const result = preflightMove({ locations: c.locations, moves: [{ classId: "models", to: join(c.root, "mirror", "models") }] });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("no folder for");
  });

  test("refuses nesting against the layout the move will produce", () => {
    const c = checkout("preflight-nesting");
    adopt(c);
    // models inside the records folder is fine (records holds the root);
    // reference inside models is not.
    const result = preflightMove({
      locations: c.locations,
      moves: [
        { classId: "models", to: join(c.root, "mirror", "models") },
        { classId: "reference", to: join(c.root, "mirror", "models", "library") },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("would land inside");
  });

  test("refuses a class moved inside its own folder", () => {
    const c = checkout("preflight-self-nesting");
    adopt(c);
    const models = locateClass(c.locations, "models").path;
    const result = preflightMove({ locations: c.locations, moves: [{ classId: "models", to: join(models, "inner") }] });
    expect(result.ok).toBe(false);
  });

  test("allows siblings that share a parent (no false case clash)", () => {
    const c = checkout("preflight-siblings");
    adopt(c, { models: { path: null, generation: 1 } });
    const models = locateClass(c.locations, "models").path;
    const result = preflightMove({ locations: c.locations, moves: [{ classId: "models", to: join(dirname(models), "models-two") }] });
    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
  });

  test("needs no free space for a same-volume move and says so otherwise", () => {
    const c = checkout("preflight-space");
    adopt(c);
    const sameVolume = preflightMove({ locations: c.locations, moves: [{ classId: "models", to: join(c.root, "elsewhere", "models") }], freeBytes: () => 0 });
    expect(sameVolume.sizes[0]!.sameVolume).toBe(true);
    expect(sameVolume.problems).toEqual([]);
  });

  test("a records move always copies, so it needs space even on one volume", () => {
    const c = checkout("preflight-records-space");
    adopt(c);
    seed(c.locations.defaultRoot, { "hub.db": "sqlite bytes" });
    const result = preflightMove({ locations: c.locations, moves: [{ classId: "records", to: join(c.root, "vault") }], freeBytes: () => 0 });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("free");
  });

  test("refuses an unknown class id", () => {
    const c = checkout("preflight-unknown");
    adopt(c);
    const result = preflightMove({ locations: c.locations, moves: [{ classId: "not-a-class", to: join(c.root, "x") }] });
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("not a data class");
  });
});

describe("a move across folders", () => {
  test("moves people-files, models and reference out and back with identical hashes", async () => {
    const c = checkout("round-trip");
    adopt(c);
    const people = locateClass(c.locations, "people-files").path;
    const models = locateClass(c.locations, "models").path;
    const reference = locateClass(c.locations, "reference").path;
    seed(people, { "sage/a.txt": "attachment one", "nova/b.bin": "x".repeat(5000), "deep/nested/c.txt": "nested" });
    seed(models, { "model.gguf": "weights".repeat(1000) });
    seed(reference, { "library/book.zim": "zim bytes".repeat(300) });
    const before = { people: tree(people), models: tree(models), reference: tree(reference) };

    const mirror = join(c.root, "mirror");
    const first = await runMove({
      locations: c.locations,
      ...acrossDrives,
      moves: [
        { classId: "people-files", to: join(mirror, "people") },
        { classId: "models", to: join(mirror, "models") },
        { classId: "reference", to: join(mirror, "library") },
      ],
    });
    expect(first.moveId).toMatch(/^[0-9A-HJKMNPQRSTVWXYZ]{26}$/);
    expect(first.steps.map((step) => step.classId)).toEqual(["people-files", "models", "reference"]);
    expect(tree(join(mirror, "people"))).toEqual(before.people);
    expect(tree(join(mirror, "models"))).toEqual(before.models);
    expect(tree(join(mirror, "library"))).toEqual(before.reference);

    const moved = recordOf(c);
    expect(moved.classes["people-files"]).toMatchObject({ path: join(mirror, "people"), generation: 2 });
    expect(moved.classes.models).toMatchObject({ path: join(mirror, "models"), generation: 2 });
    expect(moved.classes.reference).toMatchObject({ path: join(mirror, "library"), generation: 2 });
    expect(readFolderMarker(join(mirror, "people"))).toMatchObject({ class: "people-files", generation: 2, moveId: first.moveId });
    // The old copies are retired, never deleted.
    expect(readFolderMarker(people)?.retired).toMatchObject({ movedTo: join(mirror, "people"), moveId: first.moveId });
    expect(tree(people)).toEqual(before.people);

    // Move back is a new move into an empty folder: the old copies go first,
    // after the first boot proved the move.
    markHealthy(c);
    for (const classId of ["people-files", "models", "reference"]) {
      deleteOldCopy({ locations: reload(c), moveId: first.moveId, classId });
    }
    expect(existsSync(people)).toBe(false);
    const back = await runMove({
      locations: reload(c),
      ...acrossDrives,
      moves: [
        { classId: "people-files", to: people },
        { classId: "models", to: models },
        { classId: "reference", to: reference },
      ],
    });
    expect(back.moveId).not.toBe(first.moveId);
    expect(tree(people)).toEqual(before.people);
    expect(tree(models)).toEqual(before.models);
    expect(tree(reference)).toEqual(before.reference);
    const home = recordOf(c);
    expect(home.classes["people-files"]).toMatchObject({ path: people, generation: 3 });
    expect(isLive(c, "people-files", people)).toBe(true);
  });

  test("a same-volume move is one directory rename and leaves no old copy", async () => {
    const c = checkout("rename");
    adopt(c);
    const models = locateClass(c.locations, "models").path;
    seed(models, { "model.gguf": "weights".repeat(200) });
    const before = tree(models);
    const target = join(c.root, "renamed-models");
    const result = await runMove({ locations: c.locations, moves: [{ classId: "models", to: target }] });
    expect(result.steps[0]!.mode).toBe("rename");
    expect(existsSync(models)).toBe(false);
    expect(tree(target)).toEqual(before);
    expect(recordOf(c).classes.models).toMatchObject({ path: target, generation: 2 });
    expect(isLive(c, "models", target)).toBe(true);
  });

  test("an empty class moves as an empty folder with its marker", async () => {
    const c = checkout("empty-class");
    adopt(c);
    const cache = locateClass(c.locations, "cache").path;
    seed(cache, { "fetch.json": "cached" });
    const target = join(c.root, "elsewhere", "cache");
    await runMove({ locations: c.locations, ...acrossDrives, moves: [{ classId: "cache", to: target }] });
    expect(readdirSync(target)).toEqual(["maipai-folder.json"]);
    expect(readFolderMarker(target)).toMatchObject({ class: "cache", generation: 2 });
    // The old cache is retired, not deleted.
    expect(existsSync(join(cache, "fetch.json"))).toBe(true);
  });

  test("the staging folder sits beside the target and is named after the move", async () => {
    const c = checkout("staging-name");
    adopt(c);
    const models = locateClass(c.locations, "models").path;
    seed(models, { "model.gguf": "weights" });
    const target = join(c.root, "mirror", "models");
    const result = await runMove({ locations: c.locations, ...acrossDrives, moves: [{ classId: "models", to: target }] });
    expect(stagingPath(result.moveId, "models", target)).toBe(join(c.root, "mirror", `.maipai-move-${result.moveId}-models`));
    expect(existsSync(stagingPath(result.moveId, "models", target))).toBe(false);
  });

  test("two classes in one run: the second switch keeps the first", async () => {
    const c = checkout("two-in-one");
    adopt(c);
    seed(locateClass(c.locations, "people-files").path, { "sage/a.txt": "one" });
    seed(locateClass(c.locations, "models").path, { "model.gguf": "two" });
    const mirror = join(c.root, "mirror");
    await runMove({
      locations: c.locations,
      ...acrossDrives,
      moves: [
        { classId: "people-files", to: join(mirror, "people") },
        { classId: "models", to: join(mirror, "models") },
      ],
    });
    expect(recordOf(c).classes["people-files"]).toMatchObject({ path: join(mirror, "people"), generation: 2 });
    expect(isLive(c, "people-files", join(mirror, "people"))).toBe(true);
    expect(isLive(c, "models", join(mirror, "models"))).toBe(true);
  });

  test("runMove itself refuses a target that holds files, and deletes none of them", async () => {
    const c = checkout("run-held");
    adopt(c);
    seed(locateClass(c.locations, "models").path, { "model.gguf": "ours" });
    const target = join(c.root, "mirror", "models");
    seed(target, { "model.gguf": "someone else's" });
    await expect(runMove({ locations: c.locations, ...acrossDrives, moves: [{ classId: "models", to: target }] })).rejects.toThrow();
    expect(readFileSync(join(target, "model.gguf"), "utf8")).toBe("someone else's");
    expect(recordOf(c).move).toBeNull();
  });

  test("a new move is refused while an earlier one is not proven", async () => {
    const c = checkout("one-at-a-time");
    adopt(c);
    seed(locateClass(c.locations, "models").path, { "model.gguf": "weights" });
    await runMove({ locations: c.locations, ...acrossDrives, moves: [{ classId: "models", to: join(c.root, "one") }] });
    await expect(runMove({ locations: reload(c), ...acrossDrives, moves: [{ classId: "people-files", to: join(c.root, "two") }] })).rejects.toThrow();
  });
});

describe("a records move", () => {
  test("copies only what the records class holds and leaves other class folders where they are", async () => {
    const c = checkout("records-move");
    adopt(c);
    const root = c.locations.defaultRoot;
    seed(root, { "hub.db": "sqlite bytes", "device-id6.txt": "device", "hub.db-wal": "wal" });
    seed(join(root, "keys"), { "keystore.key": "key material" });
    seed(join(root, "people"), { "sage/a.txt": "attachment" });
    const vault = join(c.root, "vault");
    mkdirSync(vault, { recursive: true });
    const result = await runMove({ locations: c.locations, moves: [{ classId: "records", to: vault }] });
    expect(result.steps[0]!.mode).toBe("copy");
    expect(readFileSync(join(vault, "hub.db"), "utf8")).toBe("sqlite bytes");
    expect(existsSync(join(vault, "device-id6.txt"))).toBe(true);
    // Nothing of another class is dragged along.
    expect(readdirSync(vault).sort()).toEqual(["device-id6.txt", "hub.db", "hub.db-wal", "maipai-folder.json"]);
    // Other classes keep their folders where they were, still live.
    expect(existsSync(join(root, "keys", "keystore.key"))).toBe(true);
    expect(existsSync(join(root, "people", "sage", "a.txt"))).toBe(true);
    expect(isLive(c, "keys", join(root, "keys"))).toBe(true);
    expect(recordOf(c).classes.records).toMatchObject({ path: vault, generation: 2 });
    expect(readFolderMarker(vault)).toMatchObject({ class: "records", generation: 2 });
    expect(isLive(c, "records", vault)).toBe(true);
    expect(readFolderMarker(root)?.retired).toBeTruthy();
    expect(locateClass(reload(c), "keys").path).toBe(join(root, "keys"));
  });

  test("a class folder kept under another name inside the root is neither copied nor deleted", async () => {
    const c = checkout("records-custom");
    const custom = join(c.root, "repo", "data", "my-library");
    adopt(c, { reference: { path: custom, generation: 1 } });
    const root = c.locations.defaultRoot;
    seed(root, { "hub.db": "sqlite bytes" });
    seed(custom, { "book.zim": "zim" });
    const vault = join(c.root, "vault");
    const result = await runMove({ locations: c.locations, moves: [{ classId: "records", to: vault }] });
    expect(existsSync(join(vault, "my-library"))).toBe(false);
    markHealthy(c);
    const deleted = deleteOldCopy({ locations: reload(c), moveId: result.moveId, classId: "records" });
    expect(deleted.deleted).toEqual(["hub.db"]);
    expect(existsSync(join(custom, "book.zim"))).toBe(true);
    expect(isLive(c, "reference", custom)).toBe(true);
    // The old root's marker stays: it still says what the folder was.
    expect(readFolderMarker(root)?.retired).toBeTruthy();
  });

  test("deleteOldCopy removes the records files by name and keeps the other class folders", async () => {
    const c = checkout("records-delete");
    adopt(c);
    const root = c.locations.defaultRoot;
    seed(root, { "hub.db": "sqlite bytes", "device-id6.txt": "device" });
    seed(join(root, "keys"), { "keystore.key": "key material" });
    seed(join(root, "people"), { "sage/a.txt": "attachment" });
    const vault = join(c.root, "vault");
    const run = await runMove({ locations: c.locations, moves: [{ classId: "records", to: vault }] });
    markHealthy(c);
    const result = deleteOldCopy({ locations: reload(c), moveId: run.moveId, classId: "records" });
    expect(result.deleted.sort()).toEqual(["device-id6.txt", "hub.db"]);
    expect(existsSync(join(root, "keys", "keystore.key"))).toBe(true);
    expect(existsSync(join(root, "people", "sage", "a.txt"))).toBe(true);
    expect(existsSync(join(vault, "hub.db"))).toBe(true);
    expect(recordOf(c).move).toBeNull();
  });
});

describe("a kill at every point", () => {
  const points: MoveFaultPoint[] = ["planned", "copying", "copied", "staged", "placed", "verified", "switched", "retired"];
  const committed = new Set<MoveFaultPoint>(["switched", "retired"]);

  for (const mode of ["rename", "copy"] as const) {
    test(`${mode}: recoverMove leaves exactly one live folder matching the record`, async () => {
      for (const point of points) {
        const c = checkout(`kill-${mode}-${point}`);
        adopt(c);
        const models = locateClass(c.locations, "models").path;
        seed(models, { "model.gguf": "weights".repeat(500) });
        const before = tree(models);
        const target = join(c.root, "mirror", "models");
        let killed: Error | null = null;
        try {
          await runMove({
            locations: c.locations,
            ...(mode === "copy" ? acrossDrives : {}),
            moves: [{ classId: "models", to: target }],
            fault: (hit) => {
              if (hit === point) throw new Error(`killed at ${point}`);
            },
          });
        } catch (err) {
          killed = err instanceof Error ? err : new Error(String(err));
        }
        if (mode === "rename" && (point === "staged" || point === "retired")) {
          // A rename has no staging folder and nothing to retire.
          if (!killed) continue;
        }
        expect(killed, `no fault fired at ${point}`).not.toBeNull();

        recoverMove({ locations: reload(c) });
        // Recovery twice in a row (a kill during recovery) changes nothing more.
        recoverMove({ locations: reload(c) });
        const expectedPath = committed.has(point) ? target : models;
        expect(locateClass(reload(c), "models").path, `${mode} ${point}`).toBe(expectedPath);
        expect(liveFolders(c.root, "models"), `${mode} ${point}`).toEqual([expectedPath]);
        expect(isLive(c, "models", expectedPath), `${mode} ${point}`).toBe(true);
        expect(tree(expectedPath), `${mode} ${point}`).toEqual(before);
        expect((existsSync(join(c.root, "mirror")) ? readdirSync(join(c.root, "mirror")) : []).filter((name) => name.startsWith(".maipai-move-")), `${mode} ${point}`).toEqual([]);
      }
    });
  }

  test("a kill before the switch abandons the step and boots on the old folder", async () => {
    const c = checkout("kill-copying");
    adopt(c);
    const models = locateClass(c.locations, "models").path;
    seed(models, { "model.gguf": "weights".repeat(200) });
    const target = join(c.root, "mirror", "models");
    await expect(
      runMove({
        locations: c.locations,
        ...acrossDrives,
        moves: [{ classId: "models", to: target }],
        fault: (hit) => {
          if (hit === "copied") throw new Error("power cut");
        },
      }),
    ).rejects.toThrow("power cut");
    const recovered = recoverMove({ locations: reload(c) });
    expect(recovered.actions.map((action) => action.action)).toContain("staging-deleted");
    expect(recordOf(c).move).toBeNull();
    expect(existsSync(join(models, "model.gguf"))).toBe(true);
  });

  test("a kill in the second class keeps the first class switched", async () => {
    const c = checkout("kill-second");
    adopt(c);
    seed(locateClass(c.locations, "people-files").path, { "sage/a.txt": "one" });
    const models = locateClass(c.locations, "models").path;
    seed(models, { "model.gguf": "two" });
    const mirror = join(c.root, "mirror");
    await expect(
      runMove({
        locations: c.locations,
        ...acrossDrives,
        moves: [
          { classId: "people-files", to: join(mirror, "people") },
          { classId: "models", to: join(mirror, "models") },
        ],
        fault: (hit, classId) => {
          if (classId === "models" && hit === "placed") throw new Error("power cut");
        },
      }),
    ).rejects.toThrow("power cut");
    recoverMove({ locations: reload(c) });
    expect(liveFolders(c.root, "people-files")).toEqual([join(mirror, "people")]);
    expect(isLive(c, "people-files", join(mirror, "people"))).toBe(true);
    expect(liveFolders(c.root, "models")).toEqual([models]);
    expect(isLive(c, "models", models)).toBe(true);
  });

  test("a kill during the retire is finished by the next boot", async () => {
    const c = checkout("kill-retire");
    adopt(c);
    const models = locateClass(c.locations, "models").path;
    seed(models, { "model.gguf": "weights" });
    const target = join(c.root, "mirror", "models");
    await expect(
      runMove({
        locations: c.locations,
        ...acrossDrives,
        moves: [{ classId: "models", to: target }],
        fault: (hit, classId) => {
          if (hit === "switched" && classId === "models") throw new Error("crash while retiring");
        },
      }),
    ).rejects.toThrow("crash while retiring");
    expect(readFolderMarker(models)?.retired).toBeUndefined();
    const recovered = recoverMove({ locations: reload(c) });
    expect(recovered.actions.map((action) => action.action)).toContain("retire-finished");
    expect(readFolderMarker(models)?.retired).toMatchObject({ movedTo: target });
    expect(recordOf(c).classes.models).toMatchObject({ path: target, generation: 2 });
  });

  test("recovery deletes no folder the step names that is not this move's staging folder", () => {
    const c = checkout("recover-bad-staging");
    const record = adopt(c);
    const models = locateClass(c.locations, "models").path;
    const precious = join(c.root, "precious");
    seed(precious, { "only-copy.txt": "do not delete" });
    record.move = {
      id: OTHER_MOVE,
      bootAttempts: 0,
      steps: [{ class: "models", from: models, to: join(c.root, "mirror", "models"), mode: "online", staging: precious, state: "copying", previous: { path: null, generation: 1 } }],
    };
    writeDataLocation(c.locations.recordPath, record, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
    recoverMove({ locations: reload(c) });
    expect(existsSync(join(precious, "only-copy.txt"))).toBe(true);
  });
});

describe("deleting the old copy", () => {
  test("nothing is deleted except by deleteOldCopy", async () => {
    const c = checkout("delete-only-here");
    adopt(c);
    const people = locateClass(c.locations, "people-files").path;
    seed(people, { "sage/a.txt": "attachment", "nova/b.txt": "second" });
    const target = join(c.root, "mirror", "people");
    const run = await runMove({ locations: c.locations, ...acrossDrives, moves: [{ classId: "people-files", to: target }] });
    // The old copy is still there, retired.
    expect(existsSync(join(people, "sage", "a.txt"))).toBe(true);
    expect(readFolderMarker(people)?.retired).toBeTruthy();

    markHealthy(c);
    const result = deleteOldCopy({ locations: reload(c), moveId: run.moveId, classId: "people-files" });
    expect(result.deleted.sort()).toEqual(["maipai-folder.json", "nova", "sage"]);
    expect(result.removedFolder).toBe(true);
    expect(existsSync(join(people, "sage", "a.txt"))).toBe(false);
    expect(existsSync(join(target, "sage", "a.txt"))).toBe(true);
  });

  test("the old copy is not deleted before the first boot proved the move", async () => {
    const c = checkout("delete-too-early");
    adopt(c);
    const people = locateClass(c.locations, "people-files").path;
    seed(people, { "sage/a.txt": "attachment" });
    const run = await runMove({ locations: c.locations, ...acrossDrives, moves: [{ classId: "people-files", to: join(c.root, "mirror", "people") }] });
    const result = deleteOldCopy({ locations: reload(c), moveId: run.moveId, classId: "people-files" });
    expect(result.deleted).toEqual([]);
    expect(existsSync(join(people, "sage", "a.txt"))).toBe(true);
  });

  test("an old folder that now holds another class's live folder is not deleted", async () => {
    const c = checkout("delete-live-inside");
    adopt(c);
    const people = locateClass(c.locations, "people-files").path;
    seed(people, { "sage/a.txt": "attachment" });
    const run = await runMove({ locations: c.locations, ...acrossDrives, moves: [{ classId: "people-files", to: join(c.root, "mirror", "people") }] });
    markHealthy(c);
    // Later, models is moved into the retired people folder (preflight allows
    // it: the old folder is no longer a live class folder).
    const record = recordOf(c);
    record.move = null;
    writeDataLocation(c.locations.recordPath, record, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
    seed(locateClass(reload(c), "models").path, { "model.gguf": "weights" });
    await runMove({ locations: reload(c), moves: [{ classId: "models", to: join(people, "models") }] });
    markHealthy(c);
    // Restore people's step so deleteOldCopy can find its old folder.
    const withStep = recordOf(c);
    withStep.move = { id: run.moveId, bootAttempts: 0, steps: [{ class: "people-files", from: people, to: join(c.root, "mirror", "people"), mode: "offline", staging: null, state: "healthy", previous: { path: null, generation: 1 } }] };
    writeDataLocation(c.locations.recordPath, withStep, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
    const result = deleteOldCopy({ locations: reload(c), moveId: run.moveId, classId: "people-files" });
    expect(result.deleted).toEqual([]);
    expect(existsSync(join(people, "models", "model.gguf"))).toBe(true);
    expect(isLive(c, "models", join(people, "models"))).toBe(true);
  });

  test("a folder another move retired is refused by moveId", async () => {
    const c = checkout("delete-by-moveid");
    adopt(c);
    const models = locateClass(c.locations, "models").path;
    seed(models, { "model.gguf": "weights" });
    const target = join(c.root, "mirror", "models");
    await runMove({ locations: c.locations, ...acrossDrives, moves: [{ classId: "models", to: target }] });
    markHealthy(c);
    const result = deleteOldCopy({ locations: reload(c), moveId: OTHER_MOVE, classId: "models" });
    expect(result.reason).toContain("was retired by move");
    expect(existsSync(join(models, "model.gguf"))).toBe(true);
  });

  test("a folder that is not retired yet is refused", async () => {
    const c = checkout("delete-not-retired");
    adopt(c);
    const models = locateClass(c.locations, "models").path;
    seed(models, { "model.gguf": "weights" });
    const result = deleteOldCopy({ locations: c.locations, moveId: OTHER_MOVE, classId: "models" });
    expect(result.reason).toContain("not retired yet");
    expect(existsSync(join(models, "model.gguf"))).toBe(true);
  });
});

describe("the record around a move", () => {
  test("each class's switch is its own commit point, and the steps stay for the first boot", async () => {
    const c = checkout("commit-points");
    adopt(c);
    seed(locateClass(c.locations, "people-files").path, { "sage/a.txt": "one" });
    seed(locateClass(c.locations, "models").path, { "model.gguf": "two" });
    const mirror = join(c.root, "mirror");
    const result = await runMove({
      locations: c.locations,
      moves: [
        { classId: "people-files", to: join(mirror, "people") },
        { classId: "models", to: join(mirror, "models") },
      ],
    });
    expect(result.steps[0]!.stages).toEqual(["planned", "copying", "verified", "switched"]);
    expect(result.steps[1]!.stages).toEqual(["planned", "copying", "verified", "switched"]);
    const record = recordOf(c);
    expect(record.writtenBy).toBe("move");
    expect(record.move?.steps.map((step) => [step.class, step.state])).toEqual([
      ["people-files", "switched"],
      ["models", "switched"],
    ]);
    expect(record.classes["people-files"]!.generation).toBe(2);
    expect(record.classes.models!.generation).toBe(2);
  });

  test("a second move of the same class raises the generation again", async () => {
    const c = checkout("generations");
    adopt(c);
    const models = locateClass(c.locations, "models").path;
    seed(models, { "model.gguf": "weights" });
    const first = join(c.root, "one");
    const second = join(c.root, "two");
    await runMove({ locations: c.locations, ...acrossDrives, moves: [{ classId: "models", to: first }] });
    markHealthy(c);
    await runMove({ locations: reload(c), ...acrossDrives, moves: [{ classId: "models", to: second }] });
    expect(recordOf(c).classes.models).toMatchObject({ path: second, generation: 3 });
    expect(readFolderMarker(second)).toMatchObject({ generation: 3 });
    expect(readFolderMarker(first)?.retired).toBeTruthy();
  });
});

/** What macOS privacy protection does to a background program on a removable
 * drive: the folder is there, and reading it is refused. */
function refusing(prefix: string, code = "EPERM") {
  return (path: string): string[] => {
    if (path.startsWith(prefix)) throw Object.assign(new Error(`${code}: operation not permitted, scandir '${path}'`), { code, path });
    return readdirSync(path);
  };
}

describe("a drive MaiPai is not allowed to read", () => {
  test("preflight says so, with the fix, instead of throwing", async () => {
    const h = checkout("denied");
    adopt(h);
    const drive = base("denied-drive");
    const seams = { ...acrossDrives, readDir: refusing(drive), platform: "darwin" as const };
    for (const to of [join(drive, "new", "library"), drive]) {
      const result = preflightMove({ locations: h.locations, moves: [{ classId: "reference", to }], ...seams });
      expect(result.ok).toBe(false);
      expect(result.problems).toHaveLength(1);
      expect(result.problems[0]).toContain("Full Disk Access");
      expect(result.problems[0]).toContain(process.execPath);
      expect(result.problems[0]).toContain(drive);
    }
  });

  test("other systems, and plain permissions, are not sent to Full Disk Access", async () => {
    const h = checkout("denied-plain");
    adopt(h);
    const drive = base("denied-plain-drive");
    for (const extra of [{ platform: "linux" as const, readDir: refusing(drive) }, { platform: "darwin" as const, readDir: refusing(drive, "EACCES") }]) {
      const result = preflightMove({ locations: h.locations, moves: [{ classId: "reference", to: join(drive, "library") }], ...acrossDrives, ...extra });
      expect(result.ok).toBe(false);
      expect(result.problems[0]).toContain("not allowed to use");
      expect(result.problems[0]).not.toContain("Full Disk Access");
    }
  });

  test("the move itself refuses with the same words and records nothing", async () => {
    const h = checkout("denied-run");
    adopt(h);
    const drive = base("denied-run-drive");
    await expect(runMove({ locations: h.locations, moves: [{ classId: "reference", to: join(drive, "library") }], ...acrossDrives, readDir: refusing(drive), platform: "darwin" })).rejects.toThrow("Full Disk Access");
    expect(h.locations.record?.move).toBeNull();
  });
});
