// CODE-PR-04 (migration 0306): the copy of the session pull requests into `coding_pull_requests` must survive a database where two sessions of one person hold the same pull
// request address (the table's unique index is on person and url). One row per person and address, the most recently updated session wins, and the chain finishes.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { applySkippedMigrations } from "@/db/applySkippedMigrations";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MIGRATIONS = join(import.meta.dir, "../src/db/migrations");
type Journal = { entries: Array<{ idx: number; tag: string }> };
const URL_A = "https://github.com/willow/app/pull/7"; const URL_B = "https://github.com/willow/app/pull/9";
const repo = JSON.stringify({ kind: "github", connection_id: "gitc-abcdef01", base_branch: "main", work_branch: "code/x" });

function seed(sqlite: Database, table: string, values: Record<string, string | number | null>): void {
  const cols = sqlite.query(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>;
  const row: Record<string, string | number | null> = {};
  for (const c of cols) { if (c.name in values) row[c.name] = values[c.name]!; else if (c.notnull && c.dflt_value === null) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : "seeded"; }
  const names = Object.keys(row);
  sqlite.query(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...names.map((n) => row[n]!));
}

describe("migration 0306 copies session pull requests", () => {
  test("two sessions of one person on the same pull request address do not stop the chain: one row, the newest session wins, the other session keeps its own column", () => {
    const dir = mkdtempSync(join(tmpdir(), "maipai-mig-0306-"));
    try {
      const oldFolder = join(dir, "old"); cpSync(MIGRATIONS, oldFolder, { recursive: true });
      const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8")) as Journal;
      const cut = journal.entries.findIndex((e) => e.tag === "0305_perpetual_wallflower");
      expect(cut).toBeGreaterThan(0);
      writeFileSync(join(oldFolder, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, cut + 1) }));
      const path = join(dir, "hub.db");
      const old = new Database(path); old.exec("PRAGMA foreign_keys = ON"); migrate(drizzle(old), { migrationsFolder: oldFolder });
      const at = "2026-12-01T10:00:00.000Z";
      seed(old, "people", { id: "person-owner01", display_name: "Willow", role: "owner", created_at: at, updated_at: at, hlc: at });
      const session = (id: string, url: string, number: number, updated: string) => seed(old, "coding_sessions", { id, person_id: "person-owner01", repo, pull_request: JSON.stringify({ url, number, draft: false }), created_at: at, updated_at: updated, last_activity_at: updated, hlc: at });
      session("csess-older0001", URL_A, 7, "2026-12-02T10:00:00.000Z");
      session("csess-newer0001", URL_A, 7, "2026-12-03T10:00:00.000Z");
      session("csess-other0001", URL_B, 9, "2026-12-01T10:00:00.000Z");
      old.close();
      const upgraded = new Database(path); upgraded.exec("PRAGMA foreign_keys = ON");
      try {
        applySkippedMigrations(upgraded, MIGRATIONS); migrate(drizzle(upgraded), { migrationsFolder: MIGRATIONS }); // the hub's own start-up (db/index.ts); must not throw
        const rows = upgraded.query("SELECT url, session_id FROM coding_pull_requests ORDER BY url").all();
        expect(rows).toEqual([{ url: URL_A, session_id: "csess-newer0001" }, { url: URL_B, session_id: "csess-other0001" }]);
        expect(upgraded.query("SELECT pull_request IS NOT NULL AS kept FROM coding_sessions WHERE id = 'csess-older0001'").get()).toEqual({ kept: 1 });
      } finally { upgraded.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});
