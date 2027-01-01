// DATA-LOCATION-03b: the describe/classes/show commands and uninstall.sh's
// set-aside-instead-of-delete. Every case works in its own temp directory, so
// nothing here depends on the household's real data folder, and no case
// touches /usr/local, /opt or ~/.maipai.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFolderMarker } from "@maipai/core/src/dataLocation";

const REPO = join(import.meta.dir, "..", "..");
const CLI = join(REPO, "backend", "scripts", "data-location.ts");
const UNINSTALL_SH = join(REPO, "scripts", "uninstall.sh");

function freshRoot(name: string): string {
  return mkdtempSync(join(tmpdir(), `uninstall-set-aside-${name}-`));
}

/** The stamp uninstall.sh puts on a set-aside folder, read the same way the
 * script reads it so a test run minutes from midnight still agrees with it. */
function todayStamp(): string {
  return Bun.spawnSync(["date", "+%Y%m%d"]).stdout.toString().trim();
}

const HOUSEHOLD = "01HZX0K4M0Q7W9E2R5T8Y1B3C6";

function mark(folder: string, cls: string): void {
  writeFolderMarker(folder, {
    product: "home",
    class: cls,
    householdFolderId: HOUSEHOLD,
    generation: 1,
    now: new Date("2026-01-02T03:04:05.000Z"),
  });
}

function runCli(args: string[], env: Record<string, string> = {}): { exitCode: number; stdout: string; stderr: string } {
  const result = Bun.spawnSync(["bun", CLI, ...args], { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

/** A real, migrated hub.db in `dataDir`, made by loading the database module in a child. */
function migrate(dataDir: string): void {
  const child = Bun.spawnSync(["bun", "-e", 'await import("@/db")'], { cwd: join(REPO, "backend"), env: { ...process.env, MAIPAI_DATA_DIR: dataDir }, stdout: "pipe", stderr: "pipe" });
  expect(child.exitCode).toBe(0);
}

/** Runs uninstall.sh with an answer on stdin, pointed entirely at `root`. */
function runUninstall(root: string, answer: string): { exitCode: number; stdout: string; stderr: string } {
  const env = {
    ...process.env,
    MAIPAI_HOME_ROOT: root,
    MAIPAI_DATA_DIR: join(root, "data"),
    MAIPAI_BACKUP_DIR: join(root, "backups"),
    MAIPAI_SYSTEMD_UNIT_DIR: join(root, "systemd"),
    MAIPAI_SUDOERS_FILE: join(root, "sudoers.d", "maipai-home"),
    MAIPAI_LAUNCHD_DIR: join(root, "LaunchDaemons"),
    MAIPAI_LOCAL_BIN_DIR: join(root, "bin"),
  };
  const result = Bun.spawnSync(["bash", "-c", `printf '%s\\n' "${answer}" | bash "${UNINSTALL_SH}"`], { env, stdout: "pipe", stderr: "pipe" });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

/** Creates a data folder with a migrated hub.db and two people in it. The
 * first CLI run is what migrates the database, so it happens before any row
 * is inserted; the columns named below are the ones the migration leaves
 * without a default. */
function seededRoot(name: string): string {
  const root = freshRoot(name);
  migrate(root);
  const sqlite = new Database(join(root, "hub.db"));
  sqlite.exec(`
    INSERT INTO people (id, display_name, role, avatar_seed, source, created_at, updated_at)
      VALUES ('p1', 'Sage', 'parent', 'sage', 'local', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
             ('p2', 'Marlow', 'child', 'marlow', 'local', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z');
    INSERT INTO memory_records (id, record_kind, text, category, tier, status, scope, source, importance, created_at, last_used_at)
      VALUES ('m1', 'fact', 'the dog likes the porch', 'home', 'core', 'live', 'household', 'chat', 5, '2026-01-05T00:00:00.000Z', '2026-01-05T00:00:00.000Z');
    INSERT INTO conversations (id, person_id, surface, hlc, created_at, updated_at, title)
      VALUES ('c1', 'p1', 'chat', '01HZX0K4M0Q7W9E2R5T8Y1B3C6', '2026-02-14T00:00:00.000Z', '2026-02-14T00:00:00.000Z', 'first chat');
    INSERT INTO biometric_prints (id, person_id, modality, model_id, model_sha256, dim, consent_at, consented_by_person_id, created_at, updated_at, hlc)
      VALUES ('b1', 'p1', 'face', 'arcface', 'sha256-one', 512, '2026-01-09T00:00:00.000Z', 'p1', '2026-01-09T00:00:00.000Z', '2026-01-09T00:00:00.000Z', '01HZX0K4M0Q7W9E2R5T8Y1B3C6');
    INSERT INTO hub_identity (id, instance_id, name, created_at)
      VALUES ('hub', 'instance-one', 'Quiet Otter', '2026-01-01T00:00:00.000Z');
  `);
  sqlite.close();
  return root;
}

describe("data-location.ts describe", () => {
  test("prints sizes, markers, sensitive classes and the database counts in plain words", () => {
    const root = seededRoot("describe");
    mkdirSync(join(root, "keys"));
    mkdirSync(join(root, "voice", "cloned"), { recursive: true });
    mkdirSync(join(root, "old-layout"));
    writeFileSync(join(root, "notes.txt"), "a note");
    mark(root, "records");
    mark(join(root, "keys"), "keys");
    mark(join(root, "voice", "cloned"), "cloned-voices");

    const described = runCli(["describe", root], { MAIPAI_DATA_DIR: root });

    expect(described.exitCode).toBe(0);
    expect(described.stdout).toContain(`Describing ${root}`);
    expect(described.stdout).toContain("Exists: yes");
    expect(described.stdout).toMatch(/Size: \d+(\.\d+)? (B|KB|MB|GB) across \d+ files?/);
    expect(described.stdout).toContain(`Newest file: ${new Date().getUTCFullYear()}-`);
    expect(described.stdout).toContain(`class records at depth 0 (${root})`);
    expect(described.stdout).toContain(`class keys at depth 1 (${join(root, "keys")})`);
    expect(described.stdout).toContain(`class cloned-voices at depth 2 (${join(root, "voice", "cloned")})`);
    // The keys class is sensitive as keys, cloned voices as biometric.
    expect(described.stdout).toContain("Encryption keys (keys): holds keys - ");
    expect(described.stdout).toContain("Cloned voices (cloned-voices): holds biometric data such as voice samples and face prints");
    expect(described.stdout).toContain("Unknown top-level names: home.db, notes.txt, old-layout".replace("home.db, ", ""));
    expect(described.stdout).toContain("Database ");
    expect(described.stdout).toContain("household Quiet Otter");
    expect(described.stdout).toContain("people: 2 rows, newest 2026-02-01T00:00:00.000Z");
    expect(described.stdout).toContain("memory_records: 1 row, newest 2026-01-05T00:00:00.000Z");
    expect(described.stdout).toContain("conversations: 1 row, newest 2026-02-14T00:00:00.000Z");
    expect(described.stdout).toContain("biometric_prints: 1 row, newest 2026-01-09T00:00:00.000Z");
  });

  test("never opens or creates the household database while describing or listing", () => {
    const own = freshRoot("untouched-own");
    const other = freshRoot("untouched-other");
    for (const args of [["describe", other], ["show"], ["classes"]]) expect(runCli(args, { MAIPAI_DATA_DIR: own }).exitCode).toBe(0);
    expect(readdirSync(own)).toEqual([]);
    expect(readdirSync(other)).toEqual([]);
  });

  test("says a folder does not exist instead of failing", () => {
    const root = freshRoot("describe-missing");

    const described = runCli(["describe", join(root, "not-here")], { MAIPAI_DATA_DIR: root });

    expect(described.exitCode).toBe(0);
    expect(described.stdout).toContain("Exists: no");
  });

  test("refuses to run without a path", () => {
    const described = runCli(["describe"], {});
    expect(described.exitCode).toBe(2);
    expect(described.stderr).toContain("describe <path>");
  });
});

describe("data-location.ts classes and show", () => {
  test("classes lists every class with its title, level, location and what it holds", () => {
    const listed = runCli(["classes"], { MAIPAI_DATA_DIR: freshRoot("classes") });

    expect(listed.exitCode).toBe(0);
    const lines = listed.stdout.trim().split("\n").map((line) => line.split("\t"));
    const ids = lines.map((columns) => columns[0]);
    expect(ids).toContain("records");
    expect(ids).toContain("keys");
    expect(ids).toContain("cloned-voices");
    expect(ids).toContain("received-backups");
    const records = lines.find((columns) => columns[0] === "records");
    expect(records?.[1]).toBe("Household records");
    expect(records?.[3]).toBe("root");
    const keys = lines.find((columns) => columns[0] === "keys");
    expect(keys?.[3]).toBe("root/keys");
    expect(keys?.[4]).toBe("keys");
  });

  test("show pairs each class with the folder paths.ts resolves it to", () => {
    const root = freshRoot("show");

    const shown = runCli(["show"], { MAIPAI_DATA_DIR: root });

    expect(shown.exitCode).toBe(0);
    const pairs = new Map(shown.stdout.trim().split("\n").map((line) => [line.split("\t")[0] as string, line.split("\t")[1] as string]));
    expect(pairs.get("records")).toBe(root);
    expect(pairs.get("keys")).toBe(join(root, "keys"));
    expect(pairs.get("cloned-voices")).toBe(join(root, "voice", "cloned"));
    expect(pairs.size).toBe(new Set(shown.stdout.trim().split("\n").map((line) => line.split("\t")[0])).size);
  });

  test("an unknown command prints the usage line", () => {
    const result = runCli(["nonsense"], {});
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("check|describe|classes|show");
  });
});

describe("uninstall.sh sets data folders aside", () => {
  test("describes each folder before the prompt and renames them aside on confirm", () => {
    const root = freshRoot("confirm");
    mkdirSync(join(root, "data", "logs"), { recursive: true });
    mkdirSync(join(root, "backups"));
    writeFileSync(join(root, "backups", "one.tar"), "archive");
    mkdirSync(join(root, "upgrade-backups"));
    writeFileSync(join(root, "upgrade-backups", "note.txt"), "copy");
    // A first CLI run migrates data/hub.db before the uninstaller describes it.
    migrate(join(root, "data"));
    writeFileSync(join(root, "data", "logs", "hub.log"), "log line");
    mark(join(root, "data"), "records");

    const stamp = todayStamp();
    const run = runUninstall(root, "DELETE MY DATA");

    expect(run.exitCode).toBe(0);
    // A sandboxed run never reaches for this machine's own Home keeper (HOME-KEEPER-01).
    expect(run.stdout).not.toContain("Found the Home keeper");
    // The inventory comes before the confirmation summary and before any
    // folder is renamed.
    const describedAt = run.stdout.indexOf(`Describing ${join(root, "data")}`);
    const togetherAt = run.stdout.indexOf("Together, this is every person, memory, conversation, model and backup.");
    const setAsideAt = run.stdout.indexOf("Set aside ");
    expect(describedAt).toBeGreaterThanOrEqual(0);
    expect(togetherAt).toBeGreaterThan(describedAt);
    expect(setAsideAt).toBeGreaterThan(togetherAt);
    expect(run.stdout).toContain("Sensitive classes:");
    expect(run.stdout).toContain("Database ");

    // Nothing was deleted: every folder became a dated set-aside copy.
    expect(existsSync(join(root, "data"))).toBe(false);
    expect(existsSync(join(root, `data.set-aside-${stamp}`, "logs", "hub.log"))).toBe(true);
    expect(readFileSync(join(root, `data.set-aside-${stamp}`, "logs", "hub.log"), "utf8")).toBe("log line");
    expect(existsSync(join(root, `backups.set-aside-${stamp}`, "one.tar"))).toBe(true);
    expect(existsSync(join(root, `upgrade-backups.set-aside-${stamp}`, "note.txt"))).toBe(true);
    expect(run.stdout).toContain(`Set aside ${join(root, "data")} -> ${join(root, `data.set-aside-${stamp}`)}.`);
    expect(readdirSync(root).some((name) => name.startsWith("data.set-aside-"))).toBe(true);
  });

  test("keeps everything when the answer is anything else", () => {
    const root = freshRoot("keep");
    mkdirSync(join(root, "data"), { recursive: true });
    writeFileSync(join(root, "data", "notes.txt"), "kept");

    const run = runUninstall(root, "later");

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("Kept - nothing above was touched.");
    expect(readFileSync(join(root, "data", "notes.txt"), "utf8")).toBe("kept");
    expect(readdirSync(root).filter((name) => name.includes("set-aside"))).toEqual([]);
  });

  test("a second run on the same day numbers the set-aside copies instead of colliding", () => {
    const root = freshRoot("twice");
    mkdirSync(join(root, "data"), { recursive: true });
    writeFileSync(join(root, "data", "first.txt"), "one");

    expect(runUninstall(root, "DELETE MY DATA").exitCode).toBe(0);
    mkdirSync(join(root, "data"), { recursive: true });
    writeFileSync(join(root, "data", "second.txt"), "two");
    const second = runUninstall(root, "DELETE MY DATA");

    expect(second.exitCode).toBe(0);
    const setAsides = readdirSync(root).filter((name) => name.startsWith("data.set-aside-")).sort();
    expect(setAsides.length).toBe(2);
    expect(existsSync(join(root, setAsides[0] as string, "first.txt"))).toBe(true);
    expect(existsSync(join(root, setAsides[1] as string, "second.txt"))).toBe(true);
  });

  test("rolls back a data folder into the offer with the rest of the data", () => {
    const root = freshRoot("rolled-back");
    mkdirSync(join(root, "data"), { recursive: true });
    writeFileSync(join(root, "data", "notes.txt"), "current");
    mkdirSync(join(root, "data.rolled-back-v1.0.0"), { recursive: true });
    writeFileSync(join(root, "data.rolled-back-v1.0.0", "older.txt"), "older");

    const run = runUninstall(root, "DELETE MY DATA");

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`Describing ${join(root, "data.rolled-back-v1.0.0")}`);
    expect(existsSync(join(root, `data.rolled-back-v1.0.0.set-aside-${todayStamp()}`, "older.txt"))).toBe(true);
  });

  test("a Stack install's own data folder is set aside too, even with no usable binary", () => {
    const root = freshRoot("stack");
    mkdirSync(join(root, "stack", "data"), { recursive: true });
    writeFileSync(join(root, "stack", ".user"), "sage\n");
    writeFileSync(join(root, "stack", "data", "settings.json"), "{}");

    const run = runUninstall(root, "DELETE MY DATA");

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`Describing ${join(root, "stack", "data")}`);
    expect(existsSync(join(root, "stack", `data.set-aside-${todayStamp()}`, "settings.json"))).toBe(true);
    expect(run.stdout).toContain("remove its service registration by hand as sage:");
  });

  test("the script parses", () => {
    expect(Bun.spawnSync(["bash", "-n", UNINSTALL_SH]).exitCode).toBe(0);
  });
});