// The file side of "Apply to folder": plan, apply, recover and undo over real temp folders, with no database in sight. Each test builds a person's folder,
// copies it into a workspace the way lib/codingImport.ts does, records the manifest at copy time, then changes the copy like a session would.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyPlan, ApplyRefusal, planApply, recoverApply, undoApply } from "@/lib/codingApply";
import { copyFolder, type ManifestEntry } from "@/lib/codingImport";

let root = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "code-apply-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const sha = (body: string | Buffer): string => createHash("sha256").update(body).digest("hex");
const read = (at: string): string => readFileSync(at, "utf8");
const write = (at: string, body: string): void => { mkdirSync(join(at, ".."), { recursive: true }); writeFileSync(at, body); };
const journalAt = (journalDir: string): Record<string, unknown> => JSON.parse(read(join(journalDir, "journal.json"))) as Record<string, unknown>;
const tempsIn = (dir: string): string[] => readdirSync(dir).filter((name) => name.startsWith(".maipai-apply-"));

/** A person's folder, the copy a session works in, and the journal dir, all under one temp root. */
async function rig(): Promise<{ source: string; workspace: string; journalDir: string }> {
  const source = join(root, "source");
  const workspace = join(root, "workspace");
  const journalDir = join(root, "journal");
  mkdirSync(source, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  return { source, workspace, journalDir };
}
/** The manifest exactly as a copy records it, taken from the copy itself so the hashes are the real ones. */
const manifestOf = async (workspace: string): Promise<ManifestEntry[]> => (await copyFolder(workspace, join(root, "manifest-copy"))).manifest;

describe("planApply", () => {
  test("names added, modified and deleted files, sorted", async () => {
    const { source, workspace } = await rig();
    write(join(source, "README.md"), "# Thermostat\n");
    write(join(source, "firmware", "main.c"), "int main(void) { return 0; }\n");
    write(join(source, "firmware", "notes.txt"), "old notes\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    // The session edits one file, drops another and adds a third.
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    rmSync(join(workspace, "firmware", "notes.txt"));
    write(join(workspace, "docs", "build.md"), "Run make.\n");
    write(join(workspace, "alpha.txt"), "first\n");
    const plan = await planApply(workspace, manifest);
    expect(plan.added).toEqual(["alpha.txt", "docs/build.md"]);
    expect(plan.modified).toEqual(["README.md"]);
    expect(plan.deleted).toEqual(["firmware/notes.txt"]);
  });

  test("leaves excluded names and links out of the plan", async () => {
    const { source, workspace } = await rig();
    write(join(source, "app.py"), "print('hi')\n");
    await copyFolder(source, workspace);
    write(join(workspace, ".env"), "TOKEN=abc\n");
    write(join(workspace, "node_modules", "pkg.js"), "module.exports = {};\n");
    symlinkSync(join(source, "app.py"), join(workspace, "app-link.py"));
    const plan = await planApply(workspace, await manifestOf(workspace));
    expect(plan.added).toEqual([]);
    expect(plan.modified).toEqual([]);
  });
});

describe("applyPlan", () => {
  test("adds, modifies and deletes in the person's folder", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "README.md"), "# Thermostat\n");
    write(join(source, "firmware", "main.c"), "int main(void) { return 0; }\n");
    write(join(source, "firmware", "notes.txt"), "old notes\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    rmSync(join(workspace, "firmware", "notes.txt"));
    write(join(workspace, "docs", "build.md"), "Run make.\n");
    const plan = await applyPlan(source, workspace, manifest, journalDir);
    expect(plan).toEqual({ added: ["docs/build.md"], modified: ["README.md"], deleted: ["firmware/notes.txt"] });
    expect(read(join(source, "README.md"))).toBe("# Thermostat\nBuilt with make.\n");
    expect(read(join(source, "docs", "build.md"))).toBe("Run make.\n");
    expect(existsSync(join(source, "firmware", "notes.txt"))).toBe(false);
    expect(journalAt(journalDir).state).toBe("done");
    expect(existsSync(join(journalDir, "lock"))).toBe(false);
    expect(tempsIn(source)).toEqual([]);
  });

  test("refuses and writes nothing when the original changed", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "README.md"), "# Thermostat\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(workspace, "README.md"), "# Thermostat\nBuilt with make.\n");
    write(join(source, "README.md"), "# Thermostat\nHand edited by hand.\n");
    let refusal: ApplyRefusal | null = null;
    try { await applyPlan(source, workspace, manifest, journalDir); } catch (e) { refusal = e as ApplyRefusal; }
    expect(refusal?.code).toBe("changed");
    expect(refusal?.files).toEqual(["README.md"]);
    expect(read(join(source, "README.md"))).toBe("# Thermostat\nHand edited by hand.\n");
    expect(existsSync(join(journalDir, "journal.json"))).toBe(false);
  });

  test("rolls back earlier writes when a target changes between check and rename", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "a.txt"), "a old\n");
    write(join(source, "b.txt"), "b old\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(workspace, "a.txt"), "a new\n");
    write(join(workspace, "b.txt"), "b new\n");
    const seen: string[] = [];
    let refusal: ApplyRefusal | null = null;
    try {
      await applyPlan(source, workspace, manifest, journalDir, {
        beforeRename: async (relative) => { seen.push(relative); if (relative === "b.txt") writeFileSync(join(source, "b.txt"), "hand edit\n"); },
      });
    } catch (e) { refusal = e as ApplyRefusal; }
    expect(seen).toEqual(["a.txt", "b.txt"]);
    expect(refusal?.code).toBe("changed");
    expect(refusal?.files).toEqual(["b.txt"]);
    expect(read(join(source, "a.txt"))).toBe("a old\n");
    // The person typed this while the apply ran: it is theirs and stays.
    expect(read(join(source, "b.txt"))).toBe("hand edit\n");
    expect(tempsIn(source)).toEqual([]);
  });

  test("refuses when a parent of a target is a link", async () => {
    const { source, workspace, journalDir } = await rig();
    const outside = join(root, "outside");
    mkdirSync(outside, { recursive: true });
    write(join(source, "keep.txt"), "keep\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(outside, "keep-outside.txt"), "outside\n");
    write(join(workspace, "docs", "build.md"), "Run make.\n");
    symlinkSync(outside, join(source, "docs"));
    let refusal: ApplyRefusal | null = null;
    try { await applyPlan(source, workspace, manifest, journalDir); } catch (e) { refusal = e as ApplyRefusal; }
    expect(refusal?.code).toBe("link");
    expect(read(join(source, "keep.txt"))).toBe("keep\n");
    expect(readdirSync(outside).sort()).toEqual(["keep-outside.txt"]);
  });

  test("never writes a .env from the workspace and never deletes a file the manifest never held", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "app.py"), "print('hi')\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(workspace, "app.py"), "print('bye')\n");
    write(join(source, "secrets.txt"), "not in the manifest\n");
    const plan = await applyPlan(source, workspace, manifest, journalDir);
    expect(plan.deleted).toEqual([]);
    expect(read(join(source, "secrets.txt"))).toBe("not in the manifest\n");
    expect(read(join(source, "app.py"))).toBe("print('bye')\n");
    expect(existsSync(join(source, ".env"))).toBe(false);
  });

  test("refuses a second apply while the lock file exists", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "a.txt"), "a old\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(workspace, "a.txt"), "a new\n");
    mkdirSync(journalDir, { recursive: true });
    writeFileSync(join(journalDir, "lock"), "");
    let refusal: ApplyRefusal | null = null;
    try { await applyPlan(source, workspace, manifest, journalDir); } catch (e) { refusal = e as ApplyRefusal; }
    expect(refusal?.code).toBe("locked");
    expect(read(join(source, "a.txt"))).toBe("a old\n");
  });

  test("throws nothing when the plan is empty", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "a.txt"), "same\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    let refusal: ApplyRefusal | null = null;
    try { await applyPlan(source, workspace, manifest, journalDir); } catch (e) { refusal = e as ApplyRefusal; }
    expect(refusal?.code).toBe("nothing");
  });
});

describe("recoverApply", () => {
  test("restores the folder after a crash mid-write", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "a.txt"), "a old\n");
    write(join(source, "gone.txt"), "gone old\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(workspace, "a.txt"), "a new\n");
    rmSync(join(workspace, "gone.txt"));
    write(join(workspace, "new.txt"), "brand new\n");
    await applyPlan(source, workspace, manifest, journalDir);
    // Simulate a crash: the run stopped after the journal reached state "writing".
    const journalPath = join(journalDir, "journal.json");
    writeFileSync(journalPath, JSON.stringify({ ...journalAt(journalDir), state: "writing" }, null, 2));
    expect(await recoverApply(journalDir)).toBe("rolled_back");
    expect(read(join(source, "a.txt"))).toBe("a old\n");
    expect(read(join(source, "gone.txt"))).toBe("gone old\n");
    expect(existsSync(join(source, "new.txt"))).toBe(false);
    expect(existsSync(journalPath)).toBe(false);
    expect(await recoverApply(journalDir)).toBe("none");
  });

  test("discards a prepared journal that never reached the writes", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "a.txt"), "a old\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(workspace, "a.txt"), "a new\n");
    await applyPlan(source, workspace, manifest, journalDir);
    const journalPath = join(journalDir, "journal.json");
    writeFileSync(journalPath, JSON.stringify({ ...journalAt(journalDir), state: "prepared" }, null, 2));
    writeFileSync(join(journalDir, "lock"), "");
    expect(await recoverApply(journalDir)).toBe("discarded");
    expect(existsSync(journalPath)).toBe(false);
    expect(existsSync(join(journalDir, "old"))).toBe(false);
    expect(existsSync(join(journalDir, "lock"))).toBe(false);
    expect(read(join(source, "a.txt"))).toBe("a new\n");
  });
});

describe("undoApply", () => {
  test("puts the folder back, and refuses after a hand edit", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "a.txt"), "a old\n");
    write(join(source, "gone.txt"), "gone old\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(workspace, "a.txt"), "a new\n");
    rmSync(join(workspace, "gone.txt"));
    write(join(workspace, "new.txt"), "brand new\n");
    await applyPlan(source, workspace, manifest, journalDir);
    await undoApply(journalDir);
    expect(read(join(source, "a.txt"))).toBe("a old\n");
    expect(read(join(source, "gone.txt"))).toBe("gone old\n");
    expect(existsSync(join(source, "new.txt"))).toBe(false);
    expect(existsSync(join(journalDir, "journal.json"))).toBe(false);
    writeFileSync(join(source, "a.txt"), "hand edit\n");
    let refusal: ApplyRefusal | null = null;
    try { await undoApply(journalDir); } catch (e) { refusal = e as ApplyRefusal; }
    expect(refusal?.code).toBe("nothing");
  });

  test("undoes a second apply, and refuses when a written file moved on", async () => {
    const { source, workspace, journalDir } = await rig();
    write(join(source, "a.txt"), "a old\n");
    await copyFolder(source, workspace);
    const manifest = await manifestOf(workspace);
    write(join(workspace, "a.txt"), "a new\n");
    await applyPlan(source, workspace, manifest, journalDir);
    await undoApply(journalDir);
    write(join(workspace, "a.txt"), "a newest\n");
    await applyPlan(source, workspace, manifest, journalDir);
    expect(read(join(source, "a.txt"))).toBe("a newest\n");
    expect(sha(read(join(source, "a.txt")))).toBe(sha("a newest\n"));
    writeFileSync(join(source, "a.txt"), "hand edit\n");
    let refusal: ApplyRefusal | null = null;
    try { await undoApply(journalDir); } catch (e) { refusal = e as ApplyRefusal; }
    expect(refusal?.code).toBe("changed");
    expect(refusal?.files).toEqual(["a.txt"]);
    expect(read(join(source, "a.txt"))).toBe("hand edit\n");
    expect(existsSync(join(journalDir, "journal.json"))).toBe(true);
  });
});
test("a rollback never touches what the person wrote in the meantime, and a link in the copy deletes nothing", async () => {
  const { mkdtemp, writeFile, readFile, symlink, rm } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { applyPlan, planApply } = await import("@/lib/codingApply");
  const source = await mkdtemp(join(tmpdir(), "src-")), work = await mkdtemp(join(tmpdir(), "work-")), journal = await mkdtemp(join(tmpdir(), "journal-"));
  const entry = (relative: string, text: string) => ({ relative, sha256: createHash("sha256").update(text).digest("hex"), bytes: text.length });
  for (const dir of [source, work]) for (const name of ["a.txt", "b.txt", "c.txt"]) await writeFile(join(dir, name), "old");
  const manifest = ["a.txt", "b.txt", "c.txt"].map((name) => entry(name, "old"));
  await writeFile(join(work, "a.txt"), "new a");
  await writeFile(join(work, "b.txt"), "new b");
  await writeFile(join(work, "z.txt"), "new z");
  await rm(join(work, "c.txt"));
  await symlink("/etc/hosts", join(work, "c.txt"));
  expect((await planApply(work, manifest)).deleted).toEqual([]);
  const attempt = applyPlan(source, work, manifest, journal, { beforeRename: async (relative) => { if (relative === "b.txt") { await writeFile(join(source, "b.txt"), "typed by the person"); await writeFile(join(source, "z.txt"), "the person's own file"); } } });
  await expect(attempt).rejects.toThrow();
  expect(await readFile(join(source, "a.txt"), "utf8")).toBe("old");
  expect(await readFile(join(source, "b.txt"), "utf8")).toBe("typed by the person");
  expect(await readFile(join(source, "z.txt"), "utf8")).toBe("the person's own file");
  expect(await readFile(join(source, "c.txt"), "utf8")).toBe("old");
});
