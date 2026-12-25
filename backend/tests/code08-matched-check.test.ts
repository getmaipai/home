import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMatched, format, run } from "../../scripts/code08-matched-check";

// CODE-08 step E item 1 prep: the whole-database matched check, on synthetic copies built here. Not run on live-shaped data.
function build(): { path: string; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "code08-match-"));
  const path = join(dir, "copy.db");
  const db = new Database(path);
  db.exec(`CREATE TABLE coding_messages (id TEXT PRIMARY KEY, session_id TEXT, person_id TEXT, seq INTEGER, role TEXT, parts TEXT, created_at TEXT, hlc TEXT);
    CREATE TABLE coding_queued_messages (id TEXT PRIMARY KEY, session_id TEXT);
    CREATE TABLE conversation_turn_parts (id TEXT PRIMARY KEY, turn_id TEXT, message_id TEXT, seq INTEGER, role TEXT, parts TEXT, message_created_at TEXT, source_hlc TEXT, hlc TEXT);`);
  for (const s of ["s1", "s2"]) for (let i = 1; i <= 3; i++) {
    const parts = JSON.stringify([{ type: "text", text: `line-${s}-${i}`, b: 1, a: 2 }]);
    const role = i % 2 ? "user" : "agent";
    db.run("INSERT INTO coding_messages VALUES (?,?,?,?,?,?,?,?)", [`${s}m${i}`, s, "sage", i, role, parts, "2026-12-01T00:00:00Z", `h${i}`]);
    db.run("INSERT INTO conversation_turn_parts VALUES (?,?,?,?,?,?,?,?,?)", [`ctp:${s}m${i}`, `coding:${s}:${i}`, `${s}m${i}`, i, role, JSON.stringify([{ a: 2, b: 1, type: "text", text: `line-${s}-${i}` }]), "2026-12-01T00:00:00Z", `h${i}`, `x${i}`]);
  }
  db.run("INSERT INTO coding_queued_messages VALUES ('q1','s1')");
  db.close();
  return { path, dir };
}
const mutate = (path: string, sql: string) => { const d = new Database(path); d.run(sql); d.close(); };
const check = (path: string) => { const d = new Database(path, { readonly: true }); try { return checkMatched(d); } finally { d.close(); } };

describe("code08 matched check (synthetic data)", () => {
  test("a fully matched copy is EQUAL in every session and run() exits 0", () => {
    const { path, dir } = build();
    const r = check(path);
    expect(r.equal).toBe(true);
    expect(r.sessions).toBe(2);
    expect(r.messages).toBe(6);
    expect(r.sessionsDiverged).toEqual([]);
    expect(run(path).code).toBe(0);
    rmSync(dir, { recursive: true });
  });
  test("a message with no part row is named by session and counted as missing", () => {
    const { path, dir } = build();
    mutate(path, "DELETE FROM conversation_turn_parts WHERE message_id='s2m2'");
    const r = check(path);
    expect(r.equal).toBe(false);
    expect(r.sessionsDiverged).toEqual([{ sessionId: "s2", missing: 1, extra: 0, duplicate: 0, changed: 0, order: false }]);
    expect(run(path).code).toBe(1);
    rmSync(dir, { recursive: true });
  });
  test("a part row whose message is gone is extra, and a changed text is changed", () => {
    const { path, dir } = build();
    mutate(path, "DELETE FROM coding_messages WHERE id='s1m3'");
    mutate(path, "UPDATE conversation_turn_parts SET parts='[]' WHERE message_id='s2m1'");
    const r = check(path);
    expect(r.sessionsDiverged.map((d) => [d.sessionId, d.extra, d.changed])).toEqual([["s1", 1, 0], ["s2", 0, 1]]);
    rmSync(dir, { recursive: true });
  });
  test("a part row filed under the wrong session is missing in one and extra in the other", () => {
    const { path, dir } = build();
    mutate(path, "UPDATE conversation_turn_parts SET turn_id='coding:s2:9' WHERE message_id='s1m1'");
    const r = check(path);
    expect(r.sessionsDiverged.map((d) => [d.sessionId, d.missing, d.extra])).toEqual([["s1", 1, 0], ["s2", 0, 1]]);
    rmSync(dir, { recursive: true });
  });
  test("the output carries counts and ids only, never message text", () => {
    const { path, dir } = build();
    mutate(path, "UPDATE conversation_turn_parts SET parts='[]' WHERE message_id='s1m1'");
    const text = format(check(path));
    expect(text).toContain("not run on live-shaped data");
    expect(text).toContain("RESULT: FAIL");
    expect(text).not.toContain("line-s1");
    rmSync(dir, { recursive: true });
  });
  test("the check never writes: the file is byte identical after a run", async () => {
    const { path, dir } = build();
    const before = Buffer.from(await Bun.file(path).arrayBuffer());
    run(path);
    expect(Buffer.compare(before, Buffer.from(await Bun.file(path).arrayBuffer()))).toBe(0);
    rmSync(dir, { recursive: true });
  });
  test("refuses the installed hub's folder, an empty path and a missing table", () => {
    const live = mkdtempSync(join(tmpdir(), "code08-live-"));
    expect(run(join(live, "data", "x.db"), { MAIPAI_LIVE_INSTALL_ROOT: live }).out).toContain("inside the installed hub");
    expect(run("").code).toBe(2);
    const dir = mkdtempSync(join(tmpdir(), "code08-empty-"));
    new Database(join(dir, "e.db")).close();
    const r = run(join(dir, "e.db"));
    expect(r.code).toBe(2);
    rmSync(live, { recursive: true }); rmSync(dir, { recursive: true });
  });
});
