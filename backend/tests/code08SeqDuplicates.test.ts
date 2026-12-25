// The counts-only seq check: right counts on a seeded file, never writes, and refuses a live data directory.
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seqDuplicateCounts } from "../scripts/code08-seq-duplicates";

const script = join(import.meta.dir, "..", "scripts", "code08-seq-duplicates.ts");
function seed(dir: string): void {
  const db = new Database(join(dir, "hub.db"));
  db.exec("CREATE TABLE coding_messages (id TEXT PRIMARY KEY, session_id TEXT, seq INTEGER)");
  const rows: Array<[string, number]> = [["s1", 1], ["s1", 2], ["s1", 3], ["s2", 1], ["s2", 1], ["s2", 1], ["s2", 3], ["s3", 2]];
  rows.forEach(([s, q], i) => db.query("INSERT INTO coding_messages VALUES (?, ?, ?)").run(`m${i}`, s, q));
  db.close();
}

test("counts duplicate (session, seq) groups and gaps, and writes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "seqdup-"));
  try {
    seed(dir);
    const before = statSync(join(dir, "hub.db")).mtimeMs;
    const db = new Database(join(dir, "hub.db"), { readonly: true });
    // s1 clean; s2 has seq 1 three times (1 group, 2 extra rows) and misses 2; s3 misses 1.
    expect(seqDuplicateCounts(db)).toEqual({ sessions: 3, messages: 8, sessionsWithDuplicates: 1, duplicateGroups: 1, extraRows: 2, sessionsWithGaps: 2, missingSeqs: 2 });
    db.close();
    expect(statSync(join(dir, "hub.db")).mtimeMs).toBe(before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the script prints counts only for a copy, and refuses a directory that holds a live hub.lock marker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "seqdup-"));
  try {
    seed(dir);
    const ok = Bun.spawnSync(["bun", "run", script, dir], { cwd: join(import.meta.dir, ".."), env: { ...process.env } });
    expect(ok.exitCode).toBe(0);
    expect(ok.stdout.toString().trim()).toBe("sessions=3 messages=8 sessionsWithDuplicates=1 duplicateGroups=1 extraRows=2 sessionsWithGaps=2 missingSeqs=2");
    const live = Bun.spawnSync(["bun", "run", script, dir], { cwd: join(import.meta.dir, ".."), env: { ...process.env, MAIPAI_LIVE_DATA_DIR: dir } });
    expect(live.exitCode).toBe(2);
    expect(live.stderr.toString()).toContain("refused");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
