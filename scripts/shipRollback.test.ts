import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALL_SH } from "./installFixtures";

// SHIP-ROLLBACK-02. Nothing here touches the real system: maipai-promote runs with id, git, stat, find and sleep shadowed on PATH.
const PROMOTE = join(import.meta.dir, "maipai-promote");
const SHA = "a".repeat(40);

function promoteFixture(archiveFailures: number) {
  const dir = mkdtempSync(join(tmpdir(), "maipai-promote-"));
  const bin = join(dir, "bin"), fix = join(dir, "fix"), root = join(dir, "root");
  mkdirSync(bin); mkdirSync(join(fix, "scripts"), { recursive: true }); mkdirSync(join(root, "data"), { recursive: true });
  writeFileSync(join(root, "data", "hub.db"), "live data");
  writeFileSync(join(fix, "scripts", "install.sh"), `#!/usr/bin/env bash\necho "$*" >> '${join(dir, "install.calls")}'\n`);
  const tool = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  tool("id", "echo 0");
  tool("stat", "echo 0");
  tool("find", "exit 0");
  tool("sleep", `echo "$*" >> '${join(dir, "sleep.calls")}'`);
  tool("git", `
case "$*" in
  *" archive "*)
    n=$(cat '${join(dir, "archive.count")}' 2>/dev/null || echo 0); echo $((n + 1)) > '${join(dir, "archive.count")}'
    if (( n < ${archiveFailures} )); then exit 1; fi
    exec tar -c -C '${fix}' scripts/install.sh ;;
  *" rev-parse "*) echo ${SHA} ;;
  *) exit 0 ;;
esac`);
  const run = () => Bun.spawnSync(["bash", PROMOTE, SHA.slice(0, 7)], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MAIPAI_INSTALL_ROOT: root } });
  const read = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : "");
  return { dir, root, run, read };
}

describe("maipai-promote installer extract", () => {
  test("(a) one failed extract is retried after 2 s and the install continues", () => {
    const f = promoteFixture(1);
    try {
      const r = f.run();
      expect(r.exitCode).toBe(0);
      expect(f.read("sleep.calls").trim()).toBe("2");
      expect(f.read("install.calls")).toContain("--commit");
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  test("(b) two failed extracts stop the ship with exit 75, no installer run, no rollback, data untouched", () => {
    const f = promoteFixture(2);
    try {
      const r = f.run();
      expect(r.exitCode).toBe(75);
      expect(r.stderr.toString()).toContain("hub is untouched");
      expect(f.read("install.calls")).toBe("");
      expect(readFileSync(join(f.root, "data", "hub.db"), "utf8")).toBe("live data");
      expect(readdirSync(f.root)).toEqual(["data"]);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });

  test("--rollback <tag> hands the tag to the installed installer; a bad tag is refused", () => {
    const f = promoteFixture(0);
    try {
      mkdirSync(join(f.root, "scripts"));
      writeFileSync(join(f.root, "scripts", "install.sh"), `#!/usr/bin/env bash\necho "$*" >> '${join(f.dir, "install.calls")}'\n`);
      const env = { ...process.env, PATH: `${join(f.dir, "bin")}:${process.env.PATH}`, MAIPAI_INSTALL_ROOT: f.root };
      expect(Bun.spawnSync(["bash", PROMOTE, "--rollback", "sha-0123abc"], { env }).exitCode).toBe(0);
      expect(f.read("install.calls").trim()).toBe("--rollback --to sha-0123abc");
      expect(Bun.spawnSync(["bash", PROMOTE, "--rollback", "$(evil)"], { env }).exitCode).toBe(64);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  });
});

describe("install.sh rollback data restore", () => {
  const bash = (script: string) => Bun.spawnSync(["bash", "-c", `source "${INSTALL_SH}"; ${script}`]);
  function setup() {
    const root = mkdtempSync(join(tmpdir(), "maipai-rb-"));
    mkdirSync(join(root, "data"), { recursive: true });
    writeFileSync(join(root, "data", "home.db"), "old data");
    expect(bash(`snapshot_data "${root}" v0.0.9`).exitCode).toBe(0);
    writeFileSync(join(root, "data", "home.db"), "live data");
    return root;
  }

  test("(c) an install that failed before the migrations began does not restore the snapshot", () => {
    const root = setup();
    try {
      const r = bash(`rollback_restore_data "${root}" v0.0.9`);
      expect(r.exitCode).toBe(0);
      expect(readFileSync(join(root, "data", "home.db"), "utf8")).toBe("live data");
      expect(readdirSync(root).filter((n) => n.startsWith("data.rolled-back"))).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("an install that got past the migrations marker restores the snapshot and clears the marker", () => {
    const root = setup();
    try {
      expect(bash(`mark_migrations_started "${root}"`).exitCode).toBe(0);
      expect(existsSync(join(root, ".migrations-started"))).toBe(true);
      expect(bash(`rollback_restore_data "${root}" v0.0.9`).exitCode).toBe(0);
      expect(readFileSync(join(root, "data", "home.db"), "utf8")).toBe("old data");
      expect(existsSync(join(root, ".migrations-started"))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// SHIP-FIX-2 (2026-12-16): the rollback put schema-185 code over a schema-187 database, which then could never start.
describe("a rollback across a migration", () => {
  const db = (path: string, version: number) => {
    const d = new Database(path, { create: true });
    d.exec(`CREATE TABLE IF NOT EXISTS __drizzle_migrations (id integer); PRAGMA user_version = ${version};`);
    d.close();
  };
  const version = (path: string) => { const d = new Database(path); const v = (d.query("PRAGMA user_version").get() as { user_version: number }).user_version; d.close(); return v; };
  function setup() {
    const base = mkdtempSync(join(tmpdir(), "maipai-cross-")), root = join(base, "install");
    mkdirSync(join(root, "data"), { recursive: true });
    db(join(root, "data", "hub.db"), 187);
    writeFileSync(join(root, ".installed-tag"), "v0.0.9\n");
    writeFileSync(join(root, ".previous-tag"), "v0.0.8\n");
    return { base, root };
  }
  function snapshot(root: string, v: number) {
    const copy = mkdtempSync(join(tmpdir(), "maipai-copy-"));
    mkdirSync(join(copy, "data")); db(join(copy, "data", "hub.db"), v);
    const dest = join(root, "upgrade-backups", "20261216-000000-from-v0.0.8");
    mkdirSync(dest, { recursive: true });
    expect(Bun.spawnSync(["tar", "-cf", join(dest, "data.tar"), "-C", copy, "data"]).exitCode).toBe(0);
    rmSync(copy, { recursive: true, force: true });
  }
  function main(base: string, root: string, args: string, extra = "") {
    const trace = join(base, "trace");
    const stubs = `
      INSTALL_ROOT_DARWIN="${root}"
      t() { echo "$*" >> "${trace}"; }
      detect_os() { echo darwin; }; detect_arch() { echo arm64; }
      require_root() { :; }; check_required_tools() { :; }; check_console_session() { :; }; disk_plan_file_for() { echo /plan.json; }; check_plan_disk() { :; }
      record_setup_plan() { :; }; launchctl() { t "launchctl $1"; }; rsync() { t rsync; }
      fetch_release_source() { mkdir -p "$2/backend"; }; check_home_pins() { :; }
      release_schema() { echo "185 0"; }; wait_for_port_free() { :; }
      find_free_port() { echo "$1"; }; ensure_bun_system_wide() { :; }; ensure_deno() { :; }; ensure_bot_host() { :; }; clear_quarantine_and_sign() { :; }
      build_app() { :; }; run_install_preflight() { :; }; setup_stack() { :; }; install_launchd_daemon() { :; }; install_log_rotation() { :; }
      install_app_helper() { :; }; install_maipai_command() { :; }; wait_for_url() { :; }; print_reboot_note() { :; }; open_setup_page() { :; }
      ${extra}
    `;
    const result = Bun.spawnSync(["bash", "-c", `source "${INSTALL_SH}"; ${stubs}\nmain ${args}`]);
    return { result, out: result.stdout.toString() + result.stderr.toString(), lines: existsSync(trace) ? readFileSync(trace, "utf8") : "" };
  }

  test.each(["no copy was taken", "the copy was skipped (direct mode)", "the copy already has the newer schema", "the copy is damaged"])("is refused when %s, and nothing is stopped or changed", (why) => {
    const { base, root } = setup();
    try {
      if (why === "the copy was skipped (direct mode)") { snapshot(root, 185); writeFileSync(join(root, ".snapshot-skipped"), "v0.0.8\n"); }
      if (why === "the copy already has the newer schema") snapshot(root, 187);
      if (why === "the copy is damaged") { snapshot(root, 185); writeFileSync(join(root, "upgrade-backups", "20261216-000000-from-v0.0.8", "data.tar"), "junk"); }
      const { result, out, lines } = main(base, root, "--rollback");
      expect(result.exitCode).toBe(3);
      expect(out).toContain("Rollback refused");
      expect(lines).toBe("");
      expect(version(join(root, "data", "hub.db"))).toBe(187);
      expect(readFileSync(join(root, ".installed-tag"), "utf8").trim()).toBe("v0.0.9");
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  test("restores the verified copy, even with no migrations marker, and keeps the newer database aside", () => {
    const { base, root } = setup();
    try {
      snapshot(root, 185);
      expect(main(base, root, "--rollback").result.exitCode).toBe(0);
      expect(version(join(root, "data", "hub.db"))).toBe(185);
      const aside = readdirSync(root).find((n) => n.startsWith("data.rolled-back-"))!;
      expect(version(join(root, aside, "hub.db"))).toBe(187);
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  test.each([["185 0", false], ["188 0", true], ["187 1", true]] as const)("direct mode upgrading to a release at schema %s takes a data copy: %p", (release, copied) => {
    const { base, root } = setup();
    try {
      const { result, lines } = main(base, root, "--version v0.1.0 --skip-data-snapshot", `release_schema() { echo "${release}"; }; snapshot_data() { t snapshot_data; }`);
      expect(result.exitCode).toBe(0);
      expect(lines.includes("snapshot_data")).toBe(copied);
      expect(existsSync(join(root, ".snapshot-skipped"))).toBe(!copied);
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  test("the data copy never leaves the database out, however large it is", () => {
    const { base, root } = setup();
    try {
      const r = Bun.spawnSync(["bash", "-c", `source "${INSTALL_SH}"; export MAIPAI_SNAPSHOT_SKIP_MIN=1k MAIPAI_SNAPSHOT_MAX_MB=0; snapshot_data "${root}" v0.0.8`]);
      expect(r.exitCode).toBe(0);
      const dir = join(root, "upgrade-backups", readdirSync(join(root, "upgrade-backups"))[0]!);
      expect(Bun.spawnSync(["tar", "-tf", join(dir, "data.tar")]).stdout.toString()).toContain("data/hub.db");
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  test("release_schema reads the schema and migration count of the target commit", () => {
    const base = mkdtempSync(join(tmpdir(), "maipai-schema-"));
    try {
      const repo = join(base, "repo"), meta = join(repo, "backend", "src", "db", "migrations", "meta");
      mkdirSync(meta, { recursive: true });
      writeFileSync(join(repo, "backend", "src", "db", "schema-version.ts"), "export const CURRENT_SCHEMA_VERSION = 185;\n");
      writeFileSync(join(meta, "_journal.json"), `{"entries":[\n{"tag": "0000_a"},\n{"tag": "0001_b"}\n]}\n`);
      const git = (...a: string[]) => Bun.spawnSync(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.test", ...a]).stdout.toString().trim();
      git("init", "-q"); git("add", "."); git("commit", "-qm", "x");
      const r = Bun.spawnSync(["bash", "-c", `source "${INSTALL_SH}"; release_schema sha-${git("rev-parse", "HEAD").slice(0, 7)} /nowhere`], { env: { ...process.env, MAIPAI_SOURCE_MIRROR: join(repo, ".git") } });
      expect(r.stdout.toString().trim()).toBe("185 2");
    } finally { rmSync(base, { recursive: true, force: true }); }
  });
});
