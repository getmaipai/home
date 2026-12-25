import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDuplicates, run } from "../../scripts/code08-dup-check";

// CODE-08 prep: synthetic copy only, built here in a temp folder. Not run on live-shaped data.
function build(extra: (db: Database) => void = () => {}): { path: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "code08-dup-"));
  const path = join(dir, "copy.db");
  const db = new Database(path);
  db.exec(`CREATE TABLE coding_messages (id TEXT PRIMARY KEY, session_id TEXT, seq INTEGER);
    CREATE TABLE conversation_turn_parts (id TEXT PRIMARY KEY, turn_id TEXT, message_id TEXT, seq INTEGER);`);
  for (const s of ["s1", "s2"]) for (let i = 1; i <= 3; i++) {
    db.run("INSERT INTO coding_messages VALUES (?,?,?)", [`${s}-m${i}`, s, i]);
    db.run("INSERT INTO conversation_turn_parts VALUES (?,?,?,?)", [`ctp:${s}-m${i}`, `coding:${s}:1`, `${s}-m${i}`, i]);
  }
  extra(db);
  db.close();
  return { path, dir };
}

describe("code08 duplicate check (synthetic data)", () => {
  test("a clean copy exits 0 and says it was not run on live-shaped data", () => {
    const { path, dir } = build();
    const r = run(path);
    expect(r.code).toBe(0);
    expect(r.out).toContain("not run on live-shaped data");
    expect(r.out).toContain("RESULT: OK");
    rmSync(dir, { recursive: true });
  });
  test("a duplicate (conversation, seq) in the copy is counted and exits 1", () => {
    const { path, dir } = build((db) => db.run("INSERT INTO conversation_turn_parts VALUES ('ctp:x','coding:s1:3','s1-mx',2)"));
    const r = run(path);
    expect(r.code).toBe(1);
    expect(r.out).toContain("conversation_turn_parts: 1");
    rmSync(dir, { recursive: true });
  });
  test("a duplicate seq inside coding_messages exits 1", () => {
    const { path, dir } = build((db) => db.run("INSERT INTO coding_messages VALUES ('s2-dup','s2',2)"));
    const db = new Database(path, { readonly: true });
    const r = checkDuplicates(db);
    db.close();
    expect(r.sourceDuplicates).toEqual([{ conversation: "s2", seq: 2, rows: 2 }]);
    expect(run(path).code).toBe(1);
    rmSync(dir, { recursive: true });
  });
  test("a different message at the same seq in the two tables exits 1", () => {
    const { path, dir } = build((db) => db.run("UPDATE conversation_turn_parts SET message_id='other' WHERE id='ctp:s1-m2'"));
    const r = run(path);
    expect(r.code).toBe(1);
    expect(r.out).toContain("between coding_messages and the copy: 1");
    rmSync(dir, { recursive: true });
  });
  test("it never writes: the database file is byte-identical after a run", async () => {
    const { path, dir } = build((db) => db.run("INSERT INTO coding_messages VALUES ('s2-dup','s2',2)"));
    const before = await Bun.file(path).arrayBuffer();
    run(path);
    expect(Buffer.compare(Buffer.from(before), Buffer.from(await Bun.file(path).arrayBuffer()))).toBe(0);
    rmSync(dir, { recursive: true });
  });
  test("it takes no default path and refuses the installed hub's folder", () => {
    expect(run(undefined).code).toBe(2);
    const live = mkdtempSync(join(tmpdir(), "code08-live-"));
    const r = run(join(live, "data", "maipai.db"), { MAIPAI_LIVE_INSTALL_ROOT: live });
    expect(r.code).toBe(2);
    expect(r.out).toContain("inside the installed hub");
    rmSync(live, { recursive: true });
  });
});
