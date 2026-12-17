// DATA-LOCATION-03a: describeFolder, the "what does this folder hold" answer a
// delete or a move reads first. Every case works in its own temp directory, so
// nothing here depends on the household's real data folder.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { writeFolderMarker } from "@maipai/core/src/dataLocation";
import { describeFolder } from "@/lib/dataLocation";

const HOUSEHOLD = "01HZX0K4M0Q7W9E2R5T8Y1B3C6";

function freshFolder(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `data-location-${name}-`));
  return dir;
}

function marker(folder: string, input: { class: string; generation?: number; retired?: boolean }): void {
  writeFolderMarker(folder, {
    product: "home",
    class: input.class,
    householdFolderId: HOUSEHOLD,
    generation: input.generation ?? 1,
    now: new Date("2026-01-02T03:04:05.000Z"),
  });
  if (input.retired) {
    // retireFolderMarker lives in core too; the shape is the same one a move writes.
    const file = join(folder, "maipai-folder.json");
    const current = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(
      file,
      `${JSON.stringify({ ...current, retired: { at: "2026-02-03T04:05:06.000Z", movedTo: "/tmp/moved-copy", moveId: HOUSEHOLD } }, null, 2)}\n`,
    );
  }
}

describe("describeFolder markers", () => {
  test("reads the folder's own marker and its subfolders' markers to depth three", () => {
    const root = freshFolder("markers");
    marker(root, { class: "records" });
    mkdirSync(join(root, "keys"));
    marker(join(root, "keys"), { class: "keys", generation: 2 });
    mkdirSync(join(root, "voice"), { recursive: true });
    mkdirSync(join(root, "voice", "cloned"));
    marker(join(root, "voice", "cloned"), { class: "cloned-voices" });
    mkdirSync(join(root, "packages", "weather", "state"), { recursive: true });
    marker(join(root, "packages", "weather", "state"), { class: "packages" });

    const described = describeFolder(root);

    const byPath = new Map(described.markers.map((entry) => [entry.path, entry]));
    expect(byPath.get(root)?.marker?.class).toBe("records");
    expect(byPath.get(root)?.depth).toBe(0);
    expect(byPath.get(join(root, "keys"))?.marker?.class).toBe("keys");
    expect(byPath.get(join(root, "keys"))?.marker?.generation).toBe(2);
    expect(byPath.get(join(root, "voice", "cloned"))?.marker?.class).toBe("cloned-voices");
    // Depth three is scanned; anything deeper is not.
    expect(byPath.get(join(root, "packages", "weather", "state"))?.depth).toBe(3);
    expect(described.markers.every((entry) => entry.depth <= 3)).toBe(true);
  });

  test("reports a retired marker as retired and leaves the rest of it alone", () => {
    const root = freshFolder("retired");
    marker(root, { class: "models", retired: true });

    const described = describeFolder(root);

    const own = described.markers.find((entry) => entry.path === root);
    expect(own?.marker?.class).toBe("models");
    expect(own?.marker?.retired?.movedTo).toBe("/tmp/moved-copy");
  });

  test("reports a marker that fails to parse instead of throwing", () => {
    const root = freshFolder("bad-marker");
    writeFileSync(join(root, "maipai-folder.json"), "{ not json at all");
    mkdirSync(join(root, "keys"));
    marker(join(root, "keys"), { class: "keys" });

    const described = describeFolder(root);

    const broken = described.markers.find((entry) => entry.path === root);
    expect(broken?.marker).toBeNull();
    expect(broken?.error).toBeTruthy();
    expect(described.markers.some((entry) => entry.marker?.class === "keys")).toBe(true);
  });
});

describe("describeFolder sizes", () => {
  test("sums bytes, counts files and names the newest mtime", () => {
    const root = freshFolder("sizes");
    mkdirSync(join(root, "people"));
    writeFileSync(join(root, "one.txt"), "a".repeat(10));
    writeFileSync(join(root, "people", "two.txt"), "b".repeat(25));
    const old = new Date("2026-01-01T00:00:00.000Z");
    const recent = new Date("2026-03-01T00:00:00.000Z");
    utimesSync(join(root, "one.txt"), old, old);
    utimesSync(join(root, "people", "two.txt"), recent, recent);

    const described = describeFolder(root);

    expect(described.fileCount).toBe(2);
    expect(described.totalBytes).toBe(35);
    expect(described.newestMtime).toBe(recent.getTime());
  });

  test("does not follow a symlink into another tree", () => {
    const root = freshFolder("symlink");
    const outside = freshFolder("symlink-outside");
    writeFileSync(join(outside, "far.txt"), "c".repeat(7));
    writeFileSync(join(root, "near.txt"), "d");
    const link = join(root, "linked");
    const { symlinkSync } = require("node:fs") as typeof import("node:fs");
    symlinkSync(outside, link, "dir");

    const described = describeFolder(root);

    expect(described.fileCount).toBe(1);
    expect(described.totalBytes).toBe(1);
  });
});

describe("describeFolder sensitive classes", () => {
  test("names marked classes whose declaration is not 'none', with the value", () => {
    const root = freshFolder("sensitive");
    marker(root, { class: "records" });
    mkdirSync(join(root, "keys"));
    marker(join(root, "keys"), { class: "keys" });
    mkdirSync(join(root, "voice"), { recursive: true });
    mkdirSync(join(root, "voice", "cloned"));
    marker(join(root, "voice", "cloned"), { class: "cloned-voices" });
    mkdirSync(join(root, "models"));
    marker(join(root, "models"), { class: "models" });

    const described = describeFolder(root);

    const byId = new Map(described.sensitive.map((entry) => [entry.id, entry.sensitive]));
    expect(byId.get("records")).toBe("biometric");
    expect(byId.get("keys")).toBe("keys");
    expect(byId.get("cloned-voices")).toBe("biometric");
    // The models class declares sensitive "none", so it is not listed.
    expect(byId.has("models")).toBe(false);
  });
});

describe("describeFolder unknown top-level names", () => {
  test("lists names that are no class default and no records sidecar", () => {
    const root = freshFolder("unknown");
    mkdirSync(join(root, "keys"));
    mkdirSync(join(root, "voice"));
    mkdirSync(join(root, "old-layout"));
    writeFileSync(join(root, "hub.db-wal"), "");
    writeFileSync(join(root, "hub.lock"), "");
    writeFileSync(join(root, "device-id6.txt"), "id");
    writeFileSync(join(root, "maipai-folder.json"), "{}");
    writeFileSync(join(root, "factory-reset-pending.json"), "{}");
    writeFileSync(join(root, "home.db"), "");

    const described = describeFolder(root);

    expect(described.unknown).toEqual(["home.db", "old-layout"]);
  });
});

describe("describeFolder database", () => {
  function seedHubDb(file: string): void {
    const sqlite = new Database(file);
    sqlite.exec(`
      CREATE TABLE people (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE memory_records (id TEXT PRIMARY KEY, text TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE biometric_prints (id TEXT PRIMARY KEY, modality TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE hub_identity (id TEXT PRIMARY KEY, instance_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL);
      INSERT INTO people VALUES ('p1', 'Sage', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL),
                                 ('p2', 'Marlow', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z', NULL),
                                 ('p3', 'Nova', '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z');
      INSERT INTO memory_records VALUES ('m1', 'the dog likes the porch', '2026-01-05T00:00:00.000Z', NULL),
                                         ('m2', 'garden gate code', '2026-05-05T00:00:00.000Z', NULL);
      INSERT INTO conversations VALUES ('c1', 'first chat', '2026-02-14T00:00:00.000Z', '2026-02-14T00:00:00.000Z');
      INSERT INTO biometric_prints VALUES ('b1', 'face', '2026-01-09T00:00:00.000Z', NULL),
                                           ('b2', 'voice', '2026-06-09T00:00:00.000Z', NULL),
                                           ('b3', 'face', '2026-07-09T00:00:00.000Z', '2026-08-09T00:00:00.000Z');
      INSERT INTO hub_identity VALUES ('hub', 'instance-one', 'Quiet Otter', '2026-01-01T00:00:00.000Z');
    `);
    sqlite.close();
  }

  test("counts live rows and each table's newest row time", () => {
    const root = freshFolder("database");
    seedHubDb(join(root, "hub.db"));

    const described = describeFolder(root);

    expect(described.database && "tables" in described.database ? described.database.householdName : null).toBe("Quiet Otter");
    const tables = new Map((described.database as { tables: Array<{ table: string; count: number; newestAt: string | null }> }).tables.map((row) => [row.table, row]));
    expect(tables.get("people")?.count).toBe(2);
    expect(tables.get("people")?.newestAt).toBe("2026-02-01T00:00:00.000Z");
    expect(tables.get("memory_records")?.count).toBe(2);
    expect(tables.get("memory_records")?.newestAt).toBe("2026-05-05T00:00:00.000Z");
    // conversations has no deleted_at column, so every row is live.
    expect(tables.get("conversations")?.count).toBe(1);
    expect(tables.get("conversations")?.newestAt).toBe("2026-02-14T00:00:00.000Z");
    expect(tables.get("biometric_prints")?.count).toBe(2);
    expect(tables.get("biometric_prints")?.newestAt).toBe("2026-06-09T00:00:00.000Z");
  });

  test("leaves the hub.db bytes and mtime unchanged", () => {
    const root = freshFolder("database-untouched");
    const file = join(root, "hub.db");
    seedHubDb(file);
    const before = readFileSync(file);
    const beforeMtime = statSync(file).mtimeMs;
    // Push the mtime back so a rewrite would be visible even inside one second.
    const past = new Date("2026-01-01T00:00:00.000Z");
    utimesSync(file, past, past);

    describeFolder(root);

    const after = readFileSync(file);
    expect(after.equals(before)).toBe(true);
    expect(statSync(file).mtimeMs).toBe(past.getTime());
  });

  test("reports a missing table as a count of zero", () => {
    const root = freshFolder("database-minimal");
    const sqlite = new Database(join(root, "hub.db"));
    sqlite.exec("CREATE TABLE people (id TEXT PRIMARY KEY, created_at TEXT NOT NULL); INSERT INTO people VALUES ('p1', '2026-01-01T00:00:00.000Z');");
    sqlite.close();

    const described = describeFolder(root);

    const tables = new Map((described.database as { tables: Array<{ table: string; count: number; newestAt: string | null }> }).tables.map((row) => [row.table, row]));
    expect(tables.get("people")?.count).toBe(1);
    expect(tables.get("memory_records")?.count).toBe(0);
    expect(tables.get("memory_records")?.newestAt).toBeNull();
    expect(tables.get("conversations")?.count).toBe(0);
  });

  test("reports a corrupt database as an error instead of throwing", () => {
    const root = freshFolder("database-corrupt");
    writeFileSync(join(root, "hub.db"), "this is not a sqlite file, only bytes that look like one");

    const described = describeFolder(root);

    expect(described.database && "error" in described.database ? described.database.error : "").toBeTruthy();
  });

  test("is null when the folder holds no hub.db", () => {
    const root = freshFolder("database-absent");
    writeFileSync(join(root, "notes.txt"), "nothing here");

    expect(describeFolder(root).database).toBeNull();
  });
});

describe("describeFolder on a folder that does not exist", () => {
  test("gives empty results rather than failing", () => {
    const missing = join(freshFolder("missing"), "no-such-folder");

    const described = describeFolder(missing);

    expect(described.markers).toEqual([]);
    expect(described.totalBytes).toBe(0);
    expect(described.fileCount).toBe(0);
    expect(described.newestMtime).toBeNull();
    expect(described.sensitive).toEqual([]);
    expect(described.unknown).toEqual([]);
    expect(described.database).toBeNull();
  });
});