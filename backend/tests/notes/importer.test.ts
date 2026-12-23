import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { notes, people, toolAudit, toolUndo } from "@/db/schema";
import { setNotesDataRootForTests } from "@/lib/notes/vault";
import { searchNotesLexical } from "@/lib/notes/store";
import { importNotesFolder } from "@/lib/notes/importer";
import { runUndo } from "@/lib/toolUndo";
import { projectsRootFor } from "@/lib/codingImportRoots";
import { resetDb } from "../reset-db";

let root = "";
let coding = "";
let savedCodingRoot: string | undefined;
const now = new Date().toISOString();
const person = (id: string, role = "adult") => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-import-")); coding = mkdtempSync(join(tmpdir(), "notes-import-code-"));
  savedCodingRoot = process.env.MAIPAI_CODING_ROOT; process.env.MAIPAI_CODING_ROOT = coding;
  setNotesDataRootForTests(root); resetDb();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  db.insert(people).values([person("a1"), person("boss", "admin"), person("kid", "child"), person("teen", "teen"), person("guest", "guest")] as never).run();
});
afterEach(() => {
  setNotesDataRootForTests(null); if (savedCodingRoot === undefined) delete process.env.MAIPAI_CODING_ROOT; else process.env.MAIPAI_CODING_ROOT = savedCodingRoot;
  rmSync(root, { recursive: true, force: true }); rmSync(coding, { recursive: true, force: true });
});
const a1 = { id: "a1", role: "adult" }; const boss = { id: "boss", role: "admin" };
/** A source folder inside a1's projects folder; returns its relative name. */
function source(owner: string, files: Record<string, string>, name = "vault"): string {
  const base = join(projectsRootFor(owner), name);
  for (const [rel, body] of Object.entries(files)) { const file = join(base, rel); mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, body); }
  return name;
}
const vaultDir = (owner: string) => join(root, "data", "notes", "people", owner);
const git = (dir: string, ...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir }).stdout.toString().trim();

describe("notes folder importer", () => {
  test("imports markdown, keeps structure, indexes it, one commit and one audit row", () => {
    const src = source("a1", { "one.md": "---\ntitle: First\nchild_disclosure: teen_ok\nid: foreign-id\ncolor: red\n---\nquartzimport body\n", "sub/two.md": "plain second note zebrawords\n" });
    const result = importNotesFolder(a1, { sourceDir: src, scope: "person" });
    expect(result.ok).toBe(true); if (!result.ok) return;
    expect(result.imported).toBe(2); expect(result.skipped).toEqual([]); expect(result.collisions).toEqual([]);
    expect(searchNotesLexical(a1 as never, "quartzimport").length).toBe(1);
    expect(searchNotesLexical(a1 as never, "zebrawords").length).toBe(1);
    const one = readFileSync(join(vaultDir("a1"), "one.md"), "utf8");
    expect(one).toContain("title: First"); expect(one).toContain("child_disclosure: teen_ok");
    expect(one).not.toContain("color"); expect(one).not.toContain("foreign-id");
    expect(existsSync(join(vaultDir("a1"), "sub", "two.md"))).toBe(true);
    expect(git(vaultDir("a1"), "rev-list", "--count", "HEAD")).toBe("1");
    const audit = db.select().from(toolAudit).all().filter((r) => r.action === "import"); expect(audit).toHaveLength(1);
  });
  test("skips dot folders, dot files, oversize and non-markdown files with a reason", () => {
    const src = source("a1", { "ok.md": "keep me", ".obsidian/x.md": "no", ".git/y.md": "no", ".hidden.md": "no", "pic.png": "x", "big.md": "a".repeat(1024 * 1024 + 1) });
    const result = importNotesFolder(a1, { sourceDir: src, scope: "person" });
    if (!result.ok) throw new Error(result.error);
    expect(result.imported).toBe(1);
    const reasons = Object.fromEntries(result.skipped.map((s) => [s.path, s.reason]));
    expect(reasons["pic.png"]).toContain("not a markdown"); expect(reasons["big.md"]).toContain("1 MB");
    expect(Object.keys(reasons).some((p) => p.startsWith(".") || p.includes("/."))).toBe(false);
    expect(existsSync(join(vaultDir("a1"), "big.md"))).toBe(false);
  });
  test("a collision gets a numeric suffix and never overwrites", () => {
    const first = source("a1", { "plan.md": "original plan" }, "one");
    importNotesFolder(a1, { sourceDir: first, scope: "person" });
    const second = source("a1", { "plan.md": "second plan" }, "two");
    const result = importNotesFolder(a1, { sourceDir: second, scope: "person" });
    if (!result.ok) throw new Error(result.error);
    expect(result.collisions).toEqual([{ from: "plan.md", to: "plan-2.md" }]);
    expect(readFileSync(join(vaultDir("a1"), "plan.md"), "utf8")).toContain("original plan");
    expect(readFileSync(join(vaultDir("a1"), "plan-2.md"), "utf8")).toContain("second plan");
  });
  test("a path with .., an absolute path outside the root, or a link is refused", () => {
    source("a1", { "ok.md": "x" });
    const outside = mkdtempSync(join(tmpdir(), "notes-import-out-")); writeFileSync(join(outside, "secret.md"), "secret");
    symlinkSync(outside, join(projectsRootFor("a1"), "escape"));
    mkdirSync(join(projectsRootFor("a1"), "vault2")); symlinkSync(outside, join(projectsRootFor("a1"), "vault2", "inner"));
    for (const bad of ["../vault", "vault/../../x", outside, "escape", "vault2/inner"]) {
      const result = importNotesFolder(a1, { sourceDir: bad, scope: "person" });
      expect(result.ok).toBe(false); if (!result.ok) expect(result.error.length).toBeGreaterThan(20);
    }
    expect(db.select().from(notes).all()).toHaveLength(0);
    rmSync(outside, { recursive: true, force: true });
  });
  test("a link to a file inside the folder is skipped, never read", () => {
    const outside = mkdtempSync(join(tmpdir(), "notes-import-out-")); writeFileSync(join(outside, "secret.md"), "secretlink");
    const src = source("a1", { "ok.md": "fine" }); symlinkSync(join(outside, "secret.md"), join(projectsRootFor("a1"), src, "link.md"));
    const result = importNotesFolder(a1, { sourceDir: src, scope: "person" });
    if (!result.ok) throw new Error(result.error);
    expect(result.imported).toBe(1); expect(result.skipped.find((s) => s.path === "link.md")?.reason).toContain("link");
    expect(searchNotesLexical(a1 as never, "secretlink")).toHaveLength(0);
    rmSync(outside, { recursive: true, force: true });
  });
  test("a child, a teen and a guest are refused with a plain message", () => {
    for (const actor of [{ id: "kid", role: "child" }, { id: "teen", role: "teen" }, { id: "guest", role: "guest" }]) {
      const src = source(actor.id, { "a.md": "x" });
      const result = importNotesFolder(actor, { sourceDir: src, scope: "person" });
      expect(result.ok).toBe(false); if (!result.ok) { expect(result.status).toBe(403); expect(result.error).toContain("adult"); }
    }
    expect(db.select().from(notes).all()).toHaveLength(0);
  });
  test("a household import needs an admin", () => {
    const src = source("a1", { "h.md": "household import" });
    const refused = importNotesFolder(a1, { sourceDir: src, scope: "household" });
    expect(refused.ok).toBe(false); if (!refused.ok) { expect(refused.status).toBe(403); expect(refused.error).toContain("admin"); }
    const adminSrc = source("boss", { "h.md": "household import" });
    const done = importNotesFolder(boss, { sourceDir: adminSrc, scope: "household" });
    expect(done.ok && done.imported).toBe(1);
    expect(existsSync(join(root, "data", "notes", "household", "h.md"))).toBe(true);
  });
  test("at most 2000 files per run", () => {
    const files: Record<string, string> = {}; for (let i = 0; i < 2003; i++) files[`n${String(i).padStart(4, "0")}.md`] = `note ${i}`;
    const src = source("a1", files);
    const result = importNotesFolder(a1, { sourceDir: src, scope: "person" });
    if (!result.ok) throw new Error(result.error);
    expect(result.imported).toBe(2000); expect(result.skipped).toHaveLength(3); expect(result.skipped[0]!.reason).toContain("2000");
  }, 60_000);
  test("undo removes exactly the files the import added", () => {
    importNotesFolder(a1, { sourceDir: source("a1", { "mine.md": "mine before" }, "pre"), scope: "person" });
    const src = source("a1", { "a.md": "alpha", "b.md": "beta", "mine.md": "dup" });
    const result = importNotesFolder(a1, { sourceDir: src, scope: "person" });
    if (!result.ok) throw new Error(result.error);
    expect(result.imported).toBe(3);
    const receipt = db.select().from(toolUndo).all().at(-1)!;
    expect(runUndo(person("a1") as never, receipt.id).ok).toBe(true);
    expect(existsSync(join(vaultDir("a1"), "a.md"))).toBe(false); expect(existsSync(join(vaultDir("a1"), "b.md"))).toBe(false); expect(existsSync(join(vaultDir("a1"), "mine-2.md"))).toBe(false);
    expect(readFileSync(join(vaultDir("a1"), "mine.md"), "utf8")).toContain("mine before");
    expect(db.select().from(notes).all()).toHaveLength(1);
  });
  test("a vault marked read only refuses", () => {
    mkdirSync(vaultDir("a1"), { recursive: true }); writeFileSync(join(vaultDir("a1"), ".maipai-readonly"), "");
    const result = importNotesFolder(a1, { sourceDir: source("a1", { "a.md": "x" }), scope: "person" });
    expect(result.ok).toBe(false); if (!result.ok) expect(result.error).toContain("read-only");
    expect(existsSync(join(vaultDir("a1"), "a.md"))).toBe(false);
  });
});
