// CODE-08 sweep hardening: bounded per tick, isolated from retention failures, and a script guard that does not rely on a path string.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sqlite } from "@/db";
import { retentionWithSweep, sweepOrphanParts } from "@/lib/codingTurnPartsErase";
import { liveDataRefusal } from "@/lib/liveDataGuard";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); sqlite.exec("DELETE FROM conversation_turn_parts"); });
afterEach(() => { sqlite.exec("PRAGMA foreign_keys = ON"); });
const total = () => (sqlite.query("SELECT COUNT(*) AS n FROM conversation_turn_parts").get() as { n: number }).n;
function seedOrphans(n: number): void {
  sqlite.exec("PRAGMA foreign_keys = OFF");
  const ins = sqlite.query("INSERT INTO conversation_turn_parts (id, turn_id, message_id, seq, role, parts, message_created_at, source_hlc, hlc) VALUES (?, ?, ?, 1, 'user', '[]', '2026-01-01', 'h', 'h')");
  sqlite.transaction(() => { for (let i = 0; i < n; i++) ins.run(`p${i}`, `coding:gone-session:${i}`, `m${i}`); })();
  sqlite.exec("PRAGMA foreign_keys = ON");
}

describe("the sweep is bounded per tick", () => {
  test("1200 orphans take three ticks of at most 500, each reporting the remainder", () => {
    seedOrphans(1200);
    expect(sweepOrphanParts({ apply: true })).toMatchObject({ orphans: 1200, removed: 500, remaining: 700 });
    expect(total()).toBe(700);
    expect(sweepOrphanParts({ apply: true })).toMatchObject({ removed: 500, remaining: 200 });
    expect(sweepOrphanParts({ apply: true })).toMatchObject({ removed: 200, remaining: 0 });
    expect(total()).toBe(0);
  });
  test("a dry run removes nothing and still reports the full count", () => {
    seedOrphans(30);
    expect(sweepOrphanParts({ apply: false })).toMatchObject({ orphans: 30, removed: 0, remaining: 30 });
  });
});

describe("the scheduled task isolates retention and the sweep", () => {
  test("a retention failure still runs the sweep, then the failure is reported", () => {
    seedOrphans(3);
    expect(() => retentionWithSweep(() => { throw new Error("retention boom"); })).toThrow("retention boom");
    expect(total()).toBe(0);
  });
  test("a sweep failure never fails retention and retention still ran", () => {
    let ran = false;
    expect(() => retentionWithSweep(() => { ran = true; }, () => { throw new Error("sweep boom"); })).not.toThrow();
    expect(ran).toBe(true);
  });
});

describe("the live data guard", () => {
  const dir = () => realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
  test("a plain copy is allowed", () => { expect(liveDataRefusal(dir(), { MAIPAI_HUB_LOCK_PATH: join(dir(), "none.lock") })).toBeNull(); });
  test("a directory inside the live install root is refused, even through a symlink", () => {
    const root = dir(); const live = join(root, "data"); mkdirSync(live);
    const link = join(dir(), "moved"); symlinkSync(live, link);
    expect(liveDataRefusal(link, { MAIPAI_LIVE_INSTALL_ROOT: root, MAIPAI_HUB_LOCK_PATH: join(dir(), "none.lock") })).not.toBeNull();
  });
  test("the data dir the running hub's lock names is refused wherever it was moved", () => {
    const moved = dir(); const lock = join(dir(), "hub.lock");
    writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: Date.now() + 1, port: 1, dataDir: moved, cwd: "/" }));
    // process.pid is a bun process in tests, started before startedAt+2s, so it counts as live
    expect(liveDataRefusal(moved, { MAIPAI_HUB_LOCK_PATH: lock })).not.toBeNull();
  });
  test("a stale lock (dead pid) does not refuse", () => {
    const moved = dir(); const lock = join(dir(), "hub.lock");
    writeFileSync(lock, JSON.stringify({ pid: 2147483000, startedAt: Date.now(), port: 1, dataDir: moved, cwd: "/" }));
    expect(liveDataRefusal(moved, { MAIPAI_HUB_LOCK_PATH: lock })).toBeNull();
  });
  test("a directory holding a live hub.lock marker is refused", () => {
    const d = dir();
    writeFileSync(join(d, "hub.lock"), JSON.stringify({ pid: process.pid, startedAt: Date.now() + 1, port: 1, dataDir: d, cwd: "/" }));
    expect(liveDataRefusal(d, { MAIPAI_HUB_LOCK_PATH: join(dir(), "none.lock") })).not.toBeNull();
  });
  test("the configured live data dir is refused", () => {
    const d = dir();
    expect(liveDataRefusal(d, { MAIPAI_LIVE_DATA_DIR: d, MAIPAI_HUB_LOCK_PATH: join(dir(), "none.lock") })).not.toBeNull();
  });
});
