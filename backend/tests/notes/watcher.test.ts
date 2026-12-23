import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { notes, people } from "@/db/schema";
import { resetDb } from "../reset-db";
import { setNotesDataRootForTests, vaultPath, ensureVault, type VaultRef } from "@/lib/notes/vault";
import { indexVault } from "@/lib/notes/index";
import { startNotesWatcher } from "@/lib/notes/watcher";

let root = "";
const now = new Date().toISOString();
const person = (id: string) => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role: "adult", avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
const vault: VaultRef = { scope: "person", ownerPersonId: "a1" };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const titles = () => db.select().from(notes).all().map((row) => row.title).sort();
async function until(check: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await sleep(20); }
  return check();
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-watcher-")); setNotesDataRootForTests(root); resetDb();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  db.insert(people).values(person("a1") as never).run();
  ensureVault(root, vault); ensureVault(root, { scope: "household" });
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });

describe("notes watcher", () => {
  test("an edit made outside Home is indexed within the debounce window", async () => {
    const watcher = startNotesWatcher({ root, debounceMs: 50, sweepMs: 0, firstSweepMs: 0 });
    try {
      writeFileSync(vaultPath(root, vault, "outside.md"), "---\ntitle: Outside\n---\nwritten by another app\n");
      expect(await until(() => titles().includes("Outside"))).toBe(true);
      writeFileSync(vaultPath(root, vault, "outside.md"), "---\ntitle: Outside renamed\n---\nedited again\n");
      expect(await until(() => titles().includes("Outside renamed"))).toBe(true);
    } finally { watcher.close(); }
  });
  test("a deleted file leaves the index", async () => {
    writeFileSync(vaultPath(root, vault, "gone.md"), "---\ntitle: Gone\n---\nbody\n"); indexVault(vault);
    expect(titles()).toContain("Gone");
    const watcher = startNotesWatcher({ root, debounceMs: 50, sweepMs: 0, firstSweepMs: 0 });
    try {
      unlinkSync(vaultPath(root, vault, "gone.md"));
      expect(await until(() => !titles().includes("Gone"))).toBe(true);
    } finally { watcher.close(); }
  });
  test("a burst of edits indexes the vault once", async () => {
    const calls: string[] = [];
    const watcher = startNotesWatcher({ root, debounceMs: 150, sweepMs: 0, firstSweepMs: 0, index: (v) => { calls.push(v.ownerPersonId ?? v.scope); indexVault(v); } });
    try {
      for (let i = 0; i < 12; i += 1) { writeFileSync(vaultPath(root, vault, "burst.md"), `---\ntitle: Burst\n---\nversion ${i}\n`); await sleep(5); }
      expect(await until(() => titles().includes("Burst"))).toBe(true);
      await sleep(400);
      expect(calls.filter((c) => c === "a1").length).toBe(1);
    } finally { watcher.close(); }
  });
  test("the sweep catches a change the watcher missed", async () => {
    const watcher = startNotesWatcher({ root, debounceMs: 50, sweepMs: 0, firstSweepMs: 0 });
    try {
      watcher.pauseEventsForTests(true);
      writeFileSync(vaultPath(root, vault, "quiet.md"), "---\ntitle: Quiet\n---\nmissed\n");
      await sleep(200);
      expect(titles()).not.toContain("Quiet");
      await watcher.sweepNow();
      expect(titles()).toContain("Quiet");
    } finally { watcher.close(); }
  });
  test("a vault that disappears is dropped and a new vault is picked up", async () => {
    const watcher = startNotesWatcher({ root, debounceMs: 50, sweepMs: 0, firstSweepMs: 0 });
    try {
      expect(watcher.watchedCount()).toBe(2);
      rmSync(vaultPath(root, vault), { recursive: true, force: true });
      await watcher.sweepNow();
      expect(watcher.watchedCount()).toBe(1);
      ensureVault(root, { scope: "person", ownerPersonId: "b2" });
      await watcher.sweepNow();
      expect(watcher.watchedCount()).toBe(2);
    } finally { watcher.close(); }
  });
  test("a sweep indexes one vault per turn, never overlaps, and stops when closed", async () => {
    ensureVault(root, { scope: "person", ownerPersonId: "b2" }); ensureVault(root, { scope: "person", ownerPersonId: "c3" });
    let inside = 0; let overlap = false; const seen: string[] = [];
    const watcher = startNotesWatcher({ root, debounceMs: 50, sweepMs: 0, firstSweepMs: 0, index: (v) => { inside += 1; if (inside > 1) overlap = true; seen.push(v.ownerPersonId ?? v.scope); inside -= 1; } });
    const first = watcher.sweepNow(); const second = watcher.sweepNow();
    expect(second).toBe(first);
    expect(seen.length).toBe(0); // nothing ran synchronously
    await first;
    expect(overlap).toBe(false); expect(seen.length).toBe(4);
    const before = seen.length;
    const stopped = watcher.sweepNow(); watcher.close(); await stopped;
    expect(seen.length).toBe(before);
  });
  test("a failing index never throws out of the callback and closing stops everything", async () => {
    let calls = 0;
    const logs: string[] = [];
    const watcher = startNotesWatcher({ root, debounceMs: 30, sweepMs: 0, firstSweepMs: 0, log: (m) => logs.push(m), index: () => { calls += 1; throw new Error("boom secret body text"); } });
    writeFileSync(vaultPath(root, vault, "x.md"), "secret body text\n");
    expect(await until(() => calls > 0)).toBe(true);
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join(" ")).not.toContain("secret body text");
    watcher.close();
    expect(watcher.watchedCount()).toBe(0);
    const before = calls;
    writeFileSync(vaultPath(root, vault, "y.md"), "more\n");
    await sleep(150);
    expect(calls).toBe(before);
    expect(watcher.watchedCount()).toBe(0);
  });
});
