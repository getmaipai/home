// DATA-LOCATION-01a: boot from the location record. Every test builds a
// throwaway household under a temp dir. The boot tests run the real boot
// guard as a second process from a copy of the source in a temp checkout,
// so "<repoRoot>/data" is a temp folder and never this checkout's own.
import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  readDataLocation,
  readFolderMarker,
  retireFolderMarker,
  writeDataLocation,
  writeFolderMarker,
  type DataLocation,
} from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { OPT_OUT_ENV } from "@/lib/instanceLock";

const HOUSEHOLD = "01J9ZZZZZZZZZZZZZZZZZZZZZZ";
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function checkout() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "maipai-record-")));
  dirs.push(base);
  const repo = join(base, "repo");
  const backend = join(repo, "backend");
  mkdirSync(join(backend, "src", "lib"), { recursive: true });
  const source = join(import.meta.dir, "..");
  for (const name of ["bootGuard", "paths", "instanceLock", "dataRecord", "dataClasses"]) {
    copyFileSync(join(source, "src", "lib", `${name}.ts`), join(backend, "src", "lib", `${name}.ts`));
  }
  copyFileSync(join(source, "tsconfig.json"), join(backend, "tsconfig.json"));
  symlinkSync(join(source, "node_modules"), join(backend, "node_modules"), "dir");
  return { base, repo, backend, data: join(repo, "data"), record: join(base, "account", "data-location.json") };
}
type Checkout = ReturnType<typeof checkout>;

function household(c: Checkout, libraryDir?: string, folders = ["keys", "people", "models", "reference"]) {
  mkdirSync(c.data, { recursive: true });
  for (const f of folders) mkdirSync(join(c.data, f), { recursive: true });
  const db = new Database(join(c.data, "hub.db"), { create: true });
  db.run("CREATE TABLE settings_values (scope text, key text, value text)");
  if (libraryDir !== undefined) {
    db.query("INSERT INTO settings_values VALUES ('household', 'reference.library_dir', ?)").run(JSON.stringify(libraryDir));
  }
  db.close();
}

function librarySetting(c: Checkout): unknown {
  const db = new Database(join(c.data, "hub.db"), { readonly: true });
  const row = db.query("SELECT value FROM settings_values WHERE key = 'reference.library_dir'").get();
  db.close();
  return row;
}

async function boot(c: Checkout, extra: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.MAIPAI_DATA_DIR;
  delete env.MAIPAI_BACKUP_DIR;
  delete env[OPT_OUT_ENV];
  Object.assign(env, { MAIPAI_DATA_LOCATION_PATH: c.record, MAIPAI_HUB_LOCK_PATH: join(c.base, "account", "hub.lock"), PORT: "8791" }, extra);
  const script = `
    import "@/lib/bootGuard";
    import { classDir, classSource } from "@/lib/paths";
    import { unavailableClasses } from "@/lib/dataRecord";
    console.log("RESULT " + JSON.stringify({
      reference: classDir("reference"), records: classDir("records"), source: classSource("records"),
      unavailable: [...unavailableClasses().keys()],
    }));`;
  writeFileSync(join(c.backend, "boot.ts"), script);
  const child = Bun.spawn([process.execPath, "boot.ts"], { cwd: c.backend, env: env as Record<string, string>, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const line = out.split("\n").find((l) => l.startsWith("RESULT "));
  return { code, err, result: line ? JSON.parse(line.slice(7)) : null };
}

/** A written record plus marked folders for every class. */
function recorded(c: Checkout, overrides: DataLocation["classes"] = {}, productRoot = c.repo, root = c.data) {
  for (const cls of DATA_CLASSES) {
    const base = cls.default.base === "root" ? root : dirname(root);
    const folder = overrides[cls.id]?.path ?? join(base, ...cls.default.subpath.split("/"));
    mkdirSync(folder, { recursive: true });
    writeFolderMarker(folder, { product: "home", class: cls.id, householdFolderId: HOUSEHOLD, generation: 1 });
  }
  writeDataLocation(c.record, {
    schema: 2,
    productRoot,
    householdFolderId: HOUSEHOLD,
    root: { path: root },
    // Every class this release knows is listed, as adoption writes it.
    classes: { ...Object.fromEntries(DATA_CLASSES.map((cls) => [cls.id, { path: null, generation: 1 }])), ...overrides },
    writtenAt: new Date().toISOString(),
    writtenBy: "init",
    move: null,
  });
}

describe("adoption", () => {
  test("an existing household gets markers, backup overrides and a record", async () => {
    const c = checkout();
    household(c);
    mkdirSync(join(c.repo, "backups"));
    const run = await boot(c);
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    const record = readDataLocation(c.record)!;
    expect(record.writtenBy).toBe("adopt");
    expect(record.productRoot).toBe(c.repo);
    expect(record.root.path).toBe(c.data);
    expect(record.classes.backups?.path).toBe(join(c.repo, "backups"));
    expect(record.classes["received-backups"]?.path).toBe(join(c.repo, "received-backups"));
    for (const [folder, id] of [[c.data, "records"], [join(c.data, "keys"), "keys"], [join(c.data, "people"), "people-files"], [join(c.data, "models"), "models"], [join(c.repo, "backups"), "backups"]] as const) {
      expect(readFolderMarker(folder)).toMatchObject({ class: id, generation: 1, householdFolderId: record.householdFolderId });
    }
    // Adoption sets up the folders a household has not used yet, on its own
    // disk, so none of them reads as a missing drive later.
    expect(readFolderMarker(join(c.data, "projects"))?.class).toBe("projects");
    expect(readFolderMarker(join(c.repo, "received-backups"))?.class).toBe("received-backups");
    expect(record.classes.projects).toEqual({ path: null, generation: 1 });
    expect(run.result.source).toBe("record");
    // The next boot reads the record it wrote.
    const again = await boot(c);
    expect(again.code).toBe(0);
    expect(again.result.source).toBe("record");
  });

  test("a household with no keys folder still boots a second time", async () => {
    const c = checkout();
    household(c, undefined, []);
    expect((await boot(c)).code).toBe(0);
    expect((await boot(c)).code).toBe(0);
    expect(readFolderMarker(join(c.data, "keys"))?.class).toBe("keys");
  });

  test("a class added by a later release is set up once, not reported missing", async () => {
    const c = checkout();
    household(c);
    recorded(c);
    const record = readDataLocation(c.record)!;
    delete record.classes.projects;
    writeDataLocation(c.record, record);
    rmSync(join(c.data, "projects"), { recursive: true });
    const run = await boot(c);
    expect(run.code).toBe(0);
    expect(run.result.unavailable).toEqual([]);
    expect(readFolderMarker(join(c.data, "projects"))?.class).toBe("projects");
    expect(readDataLocation(c.record)!.classes.projects).toEqual({ path: null, generation: 1 });
  });

  test("a library setting naming the default folder leaves no override", async () => {
    const c = checkout();
    household(c, join(c.repo, "data", "reference"));
    expect((await boot(c)).code).toBe(0);
    expect(readDataLocation(c.record)!.classes.reference).toEqual({ path: null, generation: 1 });
    expect(librarySetting(c)).toBeNull();
  });

  test("no record is written when the keys folder cannot be marked", async () => {
    const c = checkout();
    household(c);
    chmodSync(join(c.data, "keys"), 0o500);
    const run = await boot(c);
    chmodSync(join(c.data, "keys"), 0o700);
    expect(run.code).toBe(0);
    expect(existsSync(c.record)).toBe(false);
  });

  test("an empty default folder gets nothing", async () => {
    const c = checkout();
    mkdirSync(c.data, { recursive: true });
    const run = await boot(c);
    expect(run.code).toBe(0);
    expect(existsSync(c.record)).toBe(false);
    expect(existsSync(join(c.data, "maipai-folder.json"))).toBe(false);
  });

  test("a reference library folder that exists becomes the override and the setting is cleared", async () => {
    const c = checkout();
    const library = join(c.base, "drive", "library");
    mkdirSync(library, { recursive: true });
    household(c, library);
    const run = await boot(c);
    expect(run.code).toBe(0);
    expect(readDataLocation(c.record)!.classes.reference?.path).toBe(library);
    expect(readFolderMarker(library)?.class).toBe("reference");
    expect(librarySetting(c)).toBeNull();
    expect(run.result.reference).toBe(library);
  });

  test("a library on an unplugged drive is reported, not replaced, and adoption waits for it", async () => {
    const c = checkout();
    const library = join(c.base, "unplugged", "library");
    household(c, library);
    const away = await boot(c);
    expect(away.code).toBe(0);
    expect(away.result.reference).toBe(library);
    expect(away.result.unavailable).toEqual(["reference"]);
    expect(existsSync(c.record)).toBe(false);
    expect(existsSync(library)).toBe(false);
    expect(librarySetting(c)).not.toBeNull();
    // The drive is back: the next boot adopts it.
    mkdirSync(library, { recursive: true });
    const back = await boot(c);
    expect(back.result.unavailable).toEqual([]);
    expect(readDataLocation(c.record)!.classes.reference?.path).toBe(library);
    expect(librarySetting(c)).toBeNull();
  });

  test("the reference.library_dir key is gone from the registry", () => {
    expect(getRegistryKey("reference.library_dir")).toBeUndefined();
  });
});

describe("the record", () => {
  test("a record owned by another checkout is ignored and left alone", async () => {
    const c = checkout();
    household(c);
    recorded(c, {}, join(c.base, "installed"), join(c.base, "installed", "data"));
    const before = readFileSync(c.record, "utf8");
    const run = await boot(c);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ source: "default", records: c.data });
    expect(readFileSync(c.record, "utf8")).toBe(before);
    expect(existsSync(join(c.data, "maipai-folder.json"))).toBe(false);
    expect(run.err).toContain("another install");
  });

  test("an owned record decides where each class is", async () => {
    const c = checkout();
    const root = join(c.base, "disk", "data");
    const library = join(c.base, "big", "reference");
    recorded(c, { reference: { path: library, generation: 1 } }, c.repo, root);
    const run = await boot(c);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ source: "record", records: root, reference: library, unavailable: [] });
  });

  test("a missing class folder is recorded as unavailable and never created", async () => {
    const c = checkout();
    recorded(c);
    rmSync(join(c.data, "models"), { recursive: true });
    const run = await boot(c);
    expect(run.code).toBe(0);
    expect(run.result.unavailable).toEqual(["models"]);
    expect(run.err).toContain("models");
    expect(existsSync(join(c.data, "models"))).toBe(false);
  });

  test("a retired marker refuses its class", async () => {
    const c = checkout();
    recorded(c);
    retireFolderMarker(join(c.data, "projects"), { movedTo: join(c.base, "elsewhere"), moveId: HOUSEHOLD });
    const run = await boot(c);
    expect(run.code).toBe(0);
    expect(run.result.unavailable).toEqual(["projects"]);
  });

  for (const id of ["records", "keys"]) {
    test(`a missing ${id} folder refuses to boot and creates nothing`, async () => {
      const c = checkout();
      recorded(c);
      const folder = id === "records" ? c.data : join(c.data, id);
      rmSync(folder, { recursive: true });
      const run = await boot(c);
      expect(run.code).toBe(1);
      expect(run.err).toContain("[fatal]");
      expect(run.err).toContain(folder);
      expect(existsSync(folder)).toBe(false);
    });
  }

  test("a record that cannot be understood refuses to boot", async () => {
    const c = checkout();
    mkdirSync(dirname(c.record), { recursive: true });
    writeFileSync(c.record, "not json");
    const run = await boot(c);
    expect(run.code).toBe(1);
    expect(run.err).toContain(c.record);
  });
});

describe("MAIPAI_DATA_DIR", () => {
  test("never reads or writes the record, and marks the folders that exist", async () => {
    const c = checkout();
    mkdirSync(dirname(c.record), { recursive: true });
    writeFileSync(c.record, "not json");
    const scratch = join(c.base, "scratch", "data");
    mkdirSync(join(scratch, "keys"), { recursive: true });
    const run = await boot(c, { MAIPAI_DATA_DIR: scratch });
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ source: "env", records: scratch });
    expect(readFileSync(c.record, "utf8")).toBe("not json");
    expect(readFolderMarker(scratch)?.class).toBe("records");
    expect(readFolderMarker(join(scratch, "keys"))?.householdFolderId).toBe(readFolderMarker(scratch)!.householdFolderId);
    expect(existsSync(join(scratch, "models"))).toBe(false);
  });
});
