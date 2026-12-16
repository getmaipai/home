// H1 of docs/plans/hub-folder-picker-safety-2026-12-16.md: each person's own projects folder (rules 2, 4, 5) and the runtime deny list with exactly one
// exemption (rule 6). The signed-in person's `<coding root>/<person>/projects` is created on first use; the data directory, the coding root, session
// workspaces, another person's projects, `<data>/keys` and a NAS mount inside projects are all refused around it.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, realpathSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { people } from "@/db/schema";
import { codingWorkspace, codingWorkspaceRoot } from "@/lib/codingShare";
import { createNasMount, listNasMounts } from "@/lib/nasMounts";
import { dataDir } from "@/lib/paths";
import { deniedReason, ensureProjectsRoot, listBrowseFolders, parseStoredRepoPath, projectsRootFor } from "@/lib/codingImportRoots";
import { startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); });
afterEach(() => rig.restore());

describe("the projects folder and the deny list", () => {
  test("projects_created_on_first_use", () => {
    const sage = db.insert(people).values({ id: "person-sage000001", displayName: "Sage", role: "adult", avatarSeed: "sage", source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:aaaaaa" }).returning().get();
    const nova = db.insert(people).values({ id: "person-nova000001", displayName: "Nova", role: "adult", avatarSeed: "nova", source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:aaaaab" }).returning().get();
    expect(existsSync(join(codingWorkspaceRoot(), sage.id, "projects"))).toBe(false);
    const real = ensureProjectsRoot(sage.id);
    expect(real).toBe(join(realpathSync(codingWorkspaceRoot()), sage.id, "projects"));
    expect(existsSync(real)).toBe(true);
    expect(statSync(real).isDirectory()).toBe(true);
    // readable and writable by the hub's account only (rule 4)
    expect(statSync(real).mode & 0o777).toBe(0o700);
    // no other person's folder appears
    expect(existsSync(join(codingWorkspaceRoot(), nova.id, "projects"))).toBe(false);
    expect(projectsRootFor(nova.id)).not.toBe(real);
  });

  test("only_own_projects_is_exempt", () => {
    const sage = db.insert(people).values({ id: "person-sage000002", displayName: "Sage", role: "adult", avatarSeed: "sage", source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:aaaaac" }).returning().get();
    const nova = db.insert(people).values({ id: "person-nova000002", displayName: "Nova", role: "adult", avatarSeed: "nova", source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: "1:0:aaaaad" }).returning().get();
    const root = ensureProjectsRoot(sage.id);
    mkdirSync(join(root, "thermostat"), { recursive: true });
    const codingRoot = codingWorkspaceRoot();

    // their projects folder and what is inside it are accepted
    expect(deniedReason(root, sage.id)).toBeNull();
    expect(deniedReason(join(root, "thermostat"), sage.id)).toBeNull();

    // the data directory and the coding root are refused
    expect(deniedReason(dataDir, sage.id)).not.toBeNull();
    expect(deniedReason(codingRoot, sage.id)).not.toBeNull();

    // their session workspace is refused
    const work = codingWorkspace(sage.id, "csess-worksp0001");
    mkdirSync(work, { recursive: true });
    expect(deniedReason(work, sage.id)).not.toBeNull();

    // another person's projects is refused
    ensureProjectsRoot(nova.id);
    expect(deniedReason(join(codingRoot, nova.id, "projects"), sage.id)).not.toBeNull();

    // <data>/keys is refused
    const keys = join(dataDir, "keys");
    mkdirSync(keys, { recursive: true });
    expect(deniedReason(keys, sage.id)).not.toBeNull();

    // a NAS mount placed inside projects is still refused (rule 6)
    const mountDir = join(root, "share");
    mkdirSync(mountDir, { recursive: true });
    const made = createNasMount("Family share", mountDir, []);
    expect(made.ok).toBe(true);
    expect(listNasMounts().some((m) => m.path === mountDir)).toBe(true);
    expect(deniedReason(mountDir, sage.id)).not.toBeNull();
  });

  test("a link in the person's place is refused before anything behind it is touched", () => {
    const outside = join(dataDir, "elsewhere");
    mkdirSync(join(outside, "projects"), { recursive: true, mode: 0o755 });
    chmodSync(join(outside, "projects"), 0o755);
    mkdirSync(codingWorkspaceRoot(), { recursive: true });
    symlinkSync(outside, join(codingWorkspaceRoot(), "person-link000001"));
    expect(() => ensureProjectsRoot("person-link000001")).toThrow("is a link");
    expect(statSync(join(outside, "projects")).mode & 0o777).toBe(0o755);
  });

  test("a denied folder inside projects is left out of the listing", async () => {
    const root = ensureProjectsRoot("person-list000001");
    mkdirSync(join(root, "open"));
    mkdirSync(join(root, "nas"));
    expect(createNasMount("Media", join(root, "nas"), []).ok).toBe(true);
    expect(listBrowseFolders(root, "person-list000001").map((f) => f.name)).toEqual(["open"]);
  });

  test.if(process.platform === "darwin")("another letter case does not slip past a denied folder", () => {
    const root = ensureProjectsRoot("person-case000001");
    mkdirSync(join(root, "nas"));
    expect(createNasMount("Case", join(root, "nas"), []).ok).toBe(true);
    expect(deniedReason(join(root, "NAS"), "person-case000001")).not.toBeNull();
  });

  test("the stored form parses in one place", () => {
    expect(parseStoredRepoPath("projects/thermostat")).toEqual({ relative: "thermostat" });
    expect(parseStoredRepoPath("projects/a/b")).toEqual({ relative: "a/b" });
    expect(parseStoredRepoPath("/abs/path")).toBeNull();
    expect(parseStoredRepoPath("other/x")).toBeNull();
    expect(parseStoredRepoPath("")).toBeNull();
    expect(parseStoredRepoPath("projects/../keys")).toBeNull();
    expect(parseStoredRepoPath(undefined)).toBeNull();
  });
});