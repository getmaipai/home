// H2 of docs/plans/hub-folder-picker-safety-2026-12-16.md at the library level: the walker and filter shared by upload and copy (rules 11, 12, 14), the
// scans (rule 13), the git baseline and the manifest (rule 15) and the audit row and household log (rule 23). The rig and the projects root are the ones
// tests/codingImportRoots.test.ts uses.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as tar from "tar";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { people } from "@/db/schema";
import { codingWorkspace, codingWorkspaceRoot } from "@/lib/codingShare";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { __setImportHooksForTests, copyFolder, initBaseline, seedWorkspace, seedWorkspaceForSession, setImportScanner, setStorageCapBytes, uploadIntoProjects, writeManifest } from "@/lib/codingImport";
import { listCodingEvents } from "@/lib/codingEvents";
import { createCodingSession } from "@/lib/codingSessions";
import { logsDir } from "@/lib/paths";
import { zipStore } from "@/lib/zip";
import { startRig } from "./codingRig";
import { TestClient } from "./client";

let rig: ReturnType<typeof startRig>; let root = "";
beforeEach(() => { rig = startRig(); root = mkdtempSync(join(tmpdir(), "code-import-")); });
afterEach(() => { rig.restore(); __setImportHooksForTests(null); setImportScanner(null); setStorageCapBytes(null); rmSync(root, { recursive: true, force: true }); });

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const text = (value: string) => new TextEncoder().encode(value);
const rels = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (at: string, rel: string): void => {
    for (const entry of readdirSync(join(at, rel), { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(at, next); else out.push(next);
    }
  };
  walk(dir, "");
  return out.sort();
};
const sourceWith = async (): Promise<string> => {
  const src = join(root, "source");
  mkdirSync(join(src, "firmware"), { recursive: true });
  writeFileSync(join(src, "README.md"), "# Thermostat\nBuild with make.\n");
  writeFileSync(join(src, "firmware", "main.c"), "int main(void) { return 0; }\n");
  return src;
};
const gz = async (name: string, entries: Array<{ name: string; bytes: string }>): Promise<string> => {
  const stage = join(root, `stage-${name}`);
  mkdirSync(stage, { recursive: true });
  for (const entry of entries) {
    mkdirSync(join(stage, entry.name, ".."), { recursive: true });
    writeFileSync(join(stage, entry.name), entry.bytes);
  }
  const file = join(root, `${name}.tar.gz`);
  await tar.c({ gzip: true, cwd: stage, portable: true, file }, ["."]);
  return file;
};
const readArchive = async (file: string): Promise<Uint8Array> => new Uint8Array(await Bun.file(file).arrayBuffer());
async function gitOut(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return out;
}

describe("the copy step", () => {
  test("copy_skips_links_secrets_git", async () => {
    const sage = db.insert(people).values({ id: "person-copy000001", displayName: "Sage", role: "adult", avatarSeed: "sage", source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:aaaaa1" }).returning().get();
    const src = await sourceWith();
    // a link to a key outside the tree, a hard link, a .env, a .pem, a .git folder with a token in its config and node_modules
    writeFileSync(join(root, "id_key.pem"), "-----BEGIN OPENSSH PRIVATE KEY-----\n");
    symlinkSync(join(root, "id_key.pem"), join(src, "link.pem"));
    writeFileSync(join(src, "twin.txt"), "same content twice\n");
    linkSync(join(src, "twin.txt"), join(src, "twin-hard.txt"));
    writeFileSync(join(src, ".env"), "DATABASE_URL=postgres://user@host/db\n");
    writeFileSync(join(src, "cert.pem"), "-----BEGIN CERTIFICATE-----\n");
    mkdirSync(join(src, ".git"), { recursive: true });
    writeFileSync(join(src, ".git", "config"), "[remote \"origin\"]\n\turl = https://token123abc@example.com/sage/thermostat.git\n");
    mkdirSync(join(src, "node_modules", "left-pad"), { recursive: true });
    writeFileSync(join(src, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
    mkdirSync(join(src, "__pycache__"), { recursive: true });
    writeFileSync(join(src, "__pycache__", "main.pyc"), "bytes");
    writeFileSync(join(src, "tokenizer.py"), "print(tokenizer)\n"); // kept: the word list matches whole names only

    const dest = join(root, "copied");
    const counts = await copyFolder(src, dest);
    expect(rels(dest)).toEqual(["README.md", "firmware/main.c", "tokenizer.py"]); // a file with a second name is left out (rule 14)
    expect(counts.skipped).toBeGreaterThanOrEqual(2); // the link and the hard link are counted, not copied
    expect(counts.excluded).toBeGreaterThanOrEqual(4); // .git, .env, node_modules, __pycache__
    expect(existsSync(join(dest, ".git"))).toBe(false); // the source history is not carried into the copy
    expect(readFileSync(join(src, ".git", "config"), "utf8")).toContain("token123abc"); // the original is not changed
    expect(existsSync(join(src, "node_modules", "left-pad", "index.js"))).toBe(true);
    expect(ensureProjectsRoot(sage.id).endsWith(join(sage.id, "projects"))).toBe(true);
    expect(ensureProjectsRoot(sage.id).startsWith(codingWorkspaceRoot().slice(-20))).toBe(false); // realpath may resolve the temp folder
  });

  test("copy_survives_swap_race", async () => {
    const src = await sourceWith();
    mkdirSync(join(src, "app"), { recursive: true });
    writeFileSync(join(src, "app", "keep.txt"), "kept\n");
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(join(elsewhere, "outside.txt"), "from outside\n");
    const dest = join(root, "raced");
    // between the walk and the open the folder is swapped for a link to somewhere else entirely
    __setImportHooksForTests({
      afterLstat: (at: string) => {
        if (!at.endsWith("/app")) return;
        renameSync(join(src, "app"), join(root, "app-moved"));
        symlinkSync(elsewhere, join(src, "app"));
      },
    });
    // the walk saw a folder, the open met a link: the copy stops, and nothing from outside the source is ever written (rule 14)
    await expect(copyFolder(src, dest)).rejects.toThrow("changed while Home was reading it");
    expect(existsSync(dest)).toBe(false);
  });

  test("copy_limits_stop_clean", async () => {
    const src = await sourceWith();
    for (let i = 0; i < 5; i++) writeFileSync(join(src, `f${i}.txt`), "x".repeat(1024));
    const ok = await copyFolder(src, join(root, "limits-ok"), { max_files: 10 });
    expect(ok.files).toBe(7);
    expect(readdirSync(join(root, "limits-ok")).length).toBe(7);

    // over the file limit: nothing partial is left behind and the sentence names the limit
    const many = join(root, "many");
    mkdirSync(many, { recursive: true });
    for (let i = 0; i < 6; i++) writeFileSync(join(many, `f${i}.txt`), "y");
    const capped = await copyFolder(many, join(root, "capped"), { max_files: 4 }).catch((e: Error) => e);
    expect((capped as Error).message).toContain("4");
    expect(existsSync(join(root, "capped"))).toBe(false);

    // over the total byte limit
    const big = join(root, "big");
    mkdirSync(big, { recursive: true });
    writeFileSync(join(big, "a.bin"), "z".repeat(2048));
    writeFileSync(join(big, "b.bin"), "z".repeat(2048));
    const bytesCapped = await copyFolder(big, join(root, "bytes-capped"), { max_bytes: 3000 }).catch((e: Error) => e);
    expect((bytesCapped as Error).message.toLowerCase()).toContain("kb");
    expect(existsSync(join(root, "bytes-capped"))).toBe(false);

    // over the per-file limit
    const wide = join(root, "wide");
    mkdirSync(wide, { recursive: true });
    writeFileSync(join(wide, "one.bin"), "q".repeat(4096));
    const fileCapped = await copyFolder(wide, join(root, "file-capped"), { max_file_bytes: 1024 }).catch((e: Error) => e);
    expect((fileCapped as Error).message).toContain("1 KB");
    expect(existsSync(join(root, "file-capped"))).toBe(false);

    // over the depth limit
    const deep = join(root, "deep");
    let at = deep;
    for (let i = 0; i < 5; i++) { at = join(at, `d${i}`); mkdirSync(at, { recursive: true }); }
    writeFileSync(join(at, "bottom.txt"), "deep\n");
    const depthCapped = await copyFolder(deep, join(root, "depth-capped"), { max_depth: 2 }).catch((e: Error) => e);
    expect((depthCapped as Error).message).toContain("2");
    expect(existsSync(join(root, "depth-capped"))).toBe(false);

    // over the per-person storage cap
    const stored = join(root, "stored");
    mkdirSync(stored, { recursive: true });
    writeFileSync(join(stored, "old.bin"), "w".repeat(4096));
    setStorageCapBytes(2048); // 2 KB, under the 4 KB the copy needs
    const cappedByStorage = await copyFolder(stored, join(root, "storage-capped"), { max_bytes: 1_000_000 }).catch((e: Error) => e);
    expect(String((cappedByStorage as Error).message).toLowerCase()).toContain("storage");
    expect(existsSync(join(root, "storage-capped"))).toBe(false);
  });

  test("storage_cap_counts_what_the_person_already_holds", async () => {
    const mk = (id: string): string => db.insert(people).values({ id, displayName: "Sage", role: "adult", avatarSeed: id, source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:aaaaa1" }).returning().get().id;
    const sage = mk("person-cap0000001"); const other = mk("person-cap0000002");
    const row = (id: string) => db.select().from(people).where(eq(people.id, id)).get()!;
    const repo = { kind: "hub_folder" as const, path: "projects/app", base_branch: "main", work_branch: "code/fix" };
    const a = createCodingSession(row(sage), { title: "A", repo, environment_id: "cenv-abcdef12" });
    const b = createCodingSession(row(sage), { title: "B", repo, environment_id: "cenv-abcdef12" });
    const c = createCodingSession(row(other), { title: "C", repo, environment_id: "cenv-abcdef12" });
    const src = join(root, "src"); mkdirSync(src, { recursive: true }); writeFileSync(join(src, "f.txt"), "x".repeat(3000));
    setStorageCapBytes(5000); // one 3 KB copy fits, a second 3 KB copy for the same person does not
    await seedWorkspace({ personId: sage, sessionId: a.id, source: src, baseBranch: "main", workBranch: "code/fix" });
    const second = await seedWorkspace({ personId: sage, sessionId: b.id, source: src, baseBranch: "main", workBranch: "code/fix" }).catch((e: Error) => e);
    expect(String((second as Error).message).toLowerCase()).toContain("storage");
    expect(existsSync(codingWorkspace(sage, b.id))).toBe(false);
    // another person's own cap is untouched, and the first person's copy is still there
    const third = await seedWorkspace({ personId: other, sessionId: c.id, source: src, baseBranch: "main", workBranch: "code/fix" });
    expect(third.scan).toBe("clean");
    expect(existsSync(join(codingWorkspace(sage, a.id), "f.txt"))).toBe(true);
  });

  test("scan_blocks_secret", async () => {
    const person = (id: string): string => db.insert(people).values({ id, displayName: "Sage", role: "adult", avatarSeed: id, source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: `1:0:${id.slice(-6)}` }).returning().get().id;
    const first = person("person-scan000001"); const second = person("person-scan000002");
    const firstSession = createCodingSession(db.select().from(people).where(eq(people.id, first)).get()!, { title: "Deploy", repo: { kind: "hub_folder", path: "projects/deploy", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });
    const secondSession = createCodingSession(db.select().from(people).where(eq(people.id, second)).get()!, { title: "Notes", repo: { kind: "hub_folder", path: "projects/notes", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });

    const src = await sourceWith();
    writeFileSync(join(src, "deploy.sh"), "#!/bin/sh\nmake deploy\n");
    setImportScanner(async () => []); // clean, so the first start goes through
    const seeded = await seedWorkspace({ personId: first, sessionId: firstSession.id, source: src, baseBranch: "main", workBranch: "code/fix" });
    expect(seeded.scan).toBe("clean");
    expect(seeded.files).toBe(3);

    setImportScanner(async () => [{ path: "deploy.sh", line: 2 }]);
    const other = join(root, "other");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "notes.md"), "# Notes\nNothing here.\n");
    const blocked = await seedWorkspace({ personId: second, sessionId: secondSession.id, source: other, baseBranch: "main", workBranch: "code/fix" }).catch((e: Error) => e);
    expect(String((blocked as Error).message)).toContain("deploy.sh");
    expect(String((blocked as Error).message)).toContain("line 2");
    expect(existsSync(codingWorkspace(second, secondSession.id))).toBe(false); // the partial workspace is removed
  });

  test("baseline_has_no_hooks_and_a_manifest", async () => {
    const src = await sourceWith();
    mkdirSync(join(src, ".githooks"), { recursive: true });
    writeFileSync(join(src, ".githooks", "post-checkout"), "#!/bin/sh\ntouch /tmp/maipai-hook-ran\n");
    const sessionDir = join(root, "session-dir");
    mkdirSync(sessionDir, { recursive: true });
    const work = join(sessionDir, "work");
    const counts = await copyFolder(src, work);
    const base = await initBaseline(work, { baseBranch: "main", workBranch: "code/fix" });
    expect(base.base_branch).toBe("main");
    expect((await gitOut(work, ["symbolic-ref", "--short", "HEAD"])).trim()).toBe("code/fix");
    expect((await gitOut(work, ["rev-list", "--count", "HEAD"])).trim()).toBe("1");
    expect((await gitOut(work, ["config", "--get", "core.hooksPath"])).trim()).toBe("/dev/null");
    rmSync("/tmp/maipai-hook-ran", { force: true });
    await gitOut(work, ["checkout", "-q", "main"]);
    expect(existsSync("/tmp/maipai-hook-ran")).toBe(false); // a .githooks file in the source never runs
    const manifest = await writeManifest(sessionDir, counts.manifest);
    expect(manifest).toBe(join(sessionDir, "manifest.json"));
    const listed = JSON.parse(readFileSync(manifest, "utf8")) as { files: { relative: string; sha256: string }[] };
    expect(listed.files.map((f) => f.relative).sort()).toEqual([".githooks/post-checkout", "README.md", "firmware/main.c"]);
    expect(listed.files.find((f) => f.relative === "README.md")!.sha256).toBe(sha("# Thermostat\nBuild with make.\n"));
    expect(existsSync(join(work, "manifest.json"))).toBe(false); // the manifest sits outside the sandbox mount
  });

  test("audit_row_and_logs", async () => {
    const sage = db.insert(people).values({ id: "person-audit0001", displayName: "Sage", role: "adult", avatarSeed: "sage", source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:aaaaa2" }).returning().get();
    const src = await sourceWith();
    const session = createCodingSession(sage, { title: "Thermostat", repo: { kind: "hub_folder", path: "projects/thermostat", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-abcdef12" });
    const seeded = await seedWorkspace({ personId: sage.id, sessionId: session.id, source: src, relative: "thermostat", baseBranch: "main", workBranch: "code/fix" });
    const events = listCodingEvents(sage.id, session.id);
    expect(events.map((e) => e.kind)).toEqual(["folder_import"]);
    expect(events[0]!.detail).toMatchObject({ relative: "thermostat", files: 2, bytes: seeded.bytes, skipped: 0, scan: "clean" });
    const lines = readFileSync(join(logsDir, "hub.log"), "utf8").split("\n").filter((l) => l.includes("folder_imported"));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.at(-1)).toContain("coding.folder_imported");
    expect(lines.at(-1)).not.toContain(codingWorkspaceRoot());
    expect(lines.at(-1)).not.toContain("Thermostat");
  });
});

describe("the upload step", () => {
  test("upload_refuses_escapes_and_secrets", async () => {
    const sage = db.insert(people).values({ id: "person-upload001", displayName: "Sage", role: "adult", avatarSeed: "sage", source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:aaaaa3" }).returning().get();
    const projects = ensureProjectsRoot(sage.id);

    // a plain folder upload lands in a new subfolder and keeps its shape
    const folder = await uploadIntoProjects(sage.id, {
      folder: "thermostat",
      files: [
        { name: "README.md", bytes: text("# Thermostat\n") },
        { name: "firmware/main.c", bytes: text("int main(void) { return 0; }\n") },
      ],
    });
    expect(folder.path).toBe("thermostat");
    expect(folder.files).toBe(2);
    expect(rels(join(projects, "thermostat"))).toEqual(["README.md", "firmware/main.c"]);

    // an archive upload goes into its own new subfolder
    const archived = await uploadIntoProjects(sage.id, { folder: "archived", archive: { filename: "project.tar.gz", bytes: await readArchive(await gz("project", [{ name: "src/app.ts", bytes: "export {};\n" }])) } });
    expect(archived.path).toBe("archived");
    expect(rels(join(projects, "archived"))).toEqual(["src/app.ts"]);

    // an existing folder is never replaced
    const clash = await uploadIntoProjects(sage.id, { folder: "thermostat", files: [{ name: "other.txt", bytes: text("x") }] }).then((r) => r, (e: Error) => e);
    expect(String((clash as Error).message)).toContain("already");
    expect(rels(join(projects, "thermostat"))).toEqual(["README.md", "firmware/main.c"]);

    // an entry that climbs out refuses the whole upload and leaves nothing in projects
    const climb = await uploadIntoProjects(sage.id, {
      folder: "climb",
      archive: { filename: "escape.zip", bytes: zipStore([{ name: "../../keys/x", bytes: text("key material\n") }]) },
    }).then((r) => r, (e: Error) => e);
    expect(String((climb as Error).message)).toContain("..");
    expect(existsSync(join(projects, "climb"))).toBe(false);

    // a planted key blocks the upload
    const planted = await uploadIntoProjects(sage.id, {
      folder: "planted",
      files: [
        { name: "notes.md", bytes: text("# Notes\n") },
        { name: "creds.txt", bytes: text("AKIAIOSFODNN7EXAMPLE\n") },
      ],
    }).then((r) => r, (e: Error) => e);
    expect(String((planted as Error).message)).toContain("creds.txt");
    expect(existsSync(join(projects, "planted"))).toBe(false);

    // a link entry in the archive refuses the upload
    const linked = join(root, "linked");
    mkdirSync(linked, { recursive: true });
    writeFileSync(join(linked, "real.txt"), "real\n");
    symlinkSync(join(linked, "real.txt"), join(linked, "alias.txt"));
    const linkedFile = join(root, "linked.tar.gz");
    await tar.c({ gzip: true, cwd: linked, portable: true, file: linkedFile }, ["."]);
    const withLink = await uploadIntoProjects(sage.id, { folder: "with-link", archive: { filename: "linked.tar.gz", bytes: await readArchive(linkedFile) } }).then((r) => r, (e: Error) => e);
    expect(String((withLink as Error).message)).toContain("link");
    expect(existsSync(join(projects, "with-link"))).toBe(false);

    // the limits count unpacked bytes
    const packed = await uploadIntoProjects(sage.id, { folder: "packed", archive: { filename: "packed.tar.gz", bytes: await readArchive(await gz("packed", [{ name: "a.bin", bytes: "z".repeat(4096) }])) }, limits: { max_bytes: 1024 } }).then((r) => r, (e: Error) => e);
    expect(String((packed as Error).message).toLowerCase()).toContain("kb");
    expect(existsSync(join(projects, "packed"))).toBe(false);
  });
});
describe("H2 review fixes", () => {
  const owner = async () => {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    return db.select().from(people).all()[0]!;
  };
  test("a second seed never copies over the agent's work", async () => {
    setImportScanner(async () => []);
    const me = await owner();
    mkdirSync(join(ensureProjectsRoot(me.id), "thermo"), { recursive: true });
    writeFileSync(join(ensureProjectsRoot(me.id), "thermo", "a.txt"), "source\n");
    const session = createCodingSession(me, { title: "t", environment_id: "cenv-abcdef12", repo: { kind: "hub_folder", path: "projects/thermo", base_branch: "main", work_branch: "code/t" } });
    expect((await seedWorkspaceForSession(me.id, session.id)).seeded).toBe(true);
    const file = join(codingWorkspace(me.id, session.id), "a.txt");
    writeFileSync(file, "the agent's work\n");
    expect((await seedWorkspaceForSession(me.id, session.id)).seeded).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("the agent's work\n");
  });

  test("a submodule file refuses the copy, and an archive over the size limit is refused before it unpacks", async () => {
    setImportScanner(async () => []);
    const src = await sourceWith();
    writeFileSync(join(src, ".gitmodules"), "[submodule \"x\"]\n");
    await expect(copyFolder(src, join(root, "dest"))).rejects.toThrow("submodules");
    const me = await owner();
    const zip = zipStore([{ name: "big.txt", bytes: new Uint8Array(4096) }]);
    await expect(uploadIntoProjects(me.id, { folder: "bomb", archive: { filename: "b.zip", bytes: zip }, limits: { max_bytes: 1024 } })).rejects.toThrow("unpacks to more than");
    await expect(uploadIntoProjects(me.id, { folder: "a/b", files: [{ name: "x", bytes: text("x") }] })).rejects.toThrow("not valid");
  });
});

test("an empty folder still gets its baseline, so a session can start in it", async () => {
  const work = mkdtempSync(join(tmpdir(), "empty-baseline-"));
  expect(await initBaseline(work, { baseBranch: "main", workBranch: "code/new" })).toEqual({ base_branch: "main" });
  rmSync(work, { recursive: true, force: true });
});
