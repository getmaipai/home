// PC-GRANTS-01: the migration gives each already paired computer's person a `folders` grant that asks each time, and a revoked one nothing.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MIGRATIONS = join(import.meta.dir, "../src/db/migrations");

test("a computer paired before grants keeps what its person had", () => {
  const dir = mkdtempSync(join(tmpdir(), "maipai-access-"));
  try {
    const old = join(dir, "old"); cpSync(MIGRATIONS, old, { recursive: true });
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
    const cut = journal.entries.findIndex((e) => e.tag === "0241_slow_lionheart");
    writeFileSync(join(old, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, cut + 1) }));
    const db = new Database(join(dir, "hub.db"));
    migrate(drizzle(db), { migrationsFolder: old });
    db.query("INSERT INTO people (id, display_name, role, avatar_seed, source, created_at, updated_at, hlc) VALUES ('person-aaaaaa','Sage','adult','s','hub','t','t','h')").run();
    const add = db.query("INSERT INTO coding_computers (id, person_id, key_id, name, platform, created_at, revoked_at, provenance, hlc, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)");
    add.run("pcaaaaaa", "person-aaaaaa", "key_a", "Studio", "macos", "2026-12-16T00:00:00.000Z", null, "p", "h", "t");
    add.run("pcbbbbbb", "person-aaaaaa", "key_b", "Old", "macos", "2026-12-16T00:00:00.000Z", "2026-12-16T01:00:00.000Z", "p", "h", "t");
    migrate(drizzle(db), { migrationsFolder: MIGRATIONS });
    expect(db.query("SELECT computer_id, person_id, level, folders, approval, hub_data, granted_by_person_id FROM computer_access").all()).toEqual([
      { computer_id: "pcaaaaaa", person_id: "person-aaaaaa", level: "folders", folders: '["*"]', approval: "ask_each", hub_data: 0, granted_by_person_id: "person-aaaaaa" },
    ]);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
