// HOME-KEEPER-01: the installer's half of the keeper (docs/plans/home-keeper-2026-12-16.md, slices K1-K3, K5 and K8).
// Everything runs against temporary folders with fake launchctl, curl and ps. Nothing touches /usr/local, /Library or launchd.
import { describe, test, expect, setDefaultTimeout, afterAll } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

setDefaultTimeout(30_000);
const repo = resolve(import.meta.dir, "..");
const INSTALL_SH = join(repo, "scripts/install.sh");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function fakeRoot(opts: { code?: number; db?: number; tag?: string; knownGood?: [string, number][] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "keeper-root-"));
  dirs.push(root);
  for (const d of ["data/logs", "backend/src/db", "backend/src/db/migrations/meta", "backend/node_modules", "node_modules", ".bun/bin", "bin"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, "backend/src/index.ts"), "");
  writeFileSync(join(root, "backend/src/db/schema-version.ts"), `export const CURRENT_SCHEMA_VERSION = ${opts.code ?? 187};\n`);
  writeFileSync(join(root, ".bun/bin/bun"), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  chmodSync(join(root, ".bun/bin/bun"), 0o755);
  writeFileSync(join(root, ".installed-tag"), `${opts.tag ?? "v0.1.5"}\n`);
  const db = new Database(join(root, "data/hub.db"));
  db.run(`PRAGMA user_version = ${opts.db ?? 187}`);
  db.run("CREATE TABLE keep (v text)");
  db.run("INSERT INTO keep VALUES ('family')");
  db.close();
  if (opts.knownGood) writeFileSync(join(root, "known-good.jsonl"), opts.knownGood.map(([tag, schema]) => `{"tag":"${tag}","schema":${schema},"healthyAt":"2026-12-01T00:00:00Z"}`).join("\n") + "\n");
  writeFileSync(join(root, "home.plist"), "<key>PORT</key><string>4567</string>\n");
  return root;
}

// Fakes: launchctl records its calls; repair_home_answers reads $root/answers; publishing and reinstall are stubbed per test.
function run(root: string, script: string, env: Record<string, string> = {}) {
  const prelude = `set -euo pipefail; source "${INSTALL_SH}"; export HOME_PLIST="${root}/home.plist" MAIPAI_INSTALL_ROOT="${root}" HEALTH_TRIES=2
launchctl() { echo "$*" >> "${root}/launchctl.log"; [ "$1" = print ] && return 1; return 0; }
published_release_tags() { cat "${root}/published" 2>/dev/null || true; }
tag_schema() { sed -n "s/^$1 //p" "${root}/published-schema" 2>/dev/null | head -n1; }
repair_home_answers() { [ -f "${root}/answers" ]; }
repair_wait_home() { repair_home_answers; }
repair_port_held() { [ -f "${root}/port-held" ]; }
`;
  const r = Bun.spawnSync(["bash", "-c", prelude + script], { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}
const calls = (root: string) => existsSync(join(root, "launchctl.log")) ? readFileSync(join(root, "launchctl.log"), "utf8") : "";
const dbBytes = (root: string) => readFileSync(join(root, "data/hub.db"));
const result = (root: string) => readFileSync(join(root, "result"), "utf8");
const repair = (root: string, extra = "", env: Record<string, string> = {}) =>
  run(root, `${extra}\nrun_repair darwin`, { MAIPAI_REPAIR_RESULT: join(root, "result"), ...env });

describe("K1 install lock and known-good", () => {
  test("record_known_good appends the installed tag and schema", () => {
    const root = fakeRoot({ code: 187, tag: "v0.1.9" });
    expect(run(root, `record_known_good "${root}"`).code).toBe(0);
    const line = JSON.parse(readFileSync(join(root, "known-good.jsonl"), "utf8").trim());
    expect(line.tag).toBe("v0.1.9");
    expect(line.schema).toBe(187);
    expect(line.healthyAt).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  test("the lock names a live pid, blocks another installer and ignores a dead one", () => {
    const root = fakeRoot();
    const live = Bun.spawn(["sleep", "20"]);
    try {
      writeFileSync(join(root, ".install.lock"), `${live.pid}\n`);
      expect(run(root, `install_lock_take "${root}" 0`).code).not.toBe(0);
      expect(run(root, `install_lock_holder "${root}"`).out.trim()).toBe(String(live.pid));
    } finally { live.kill(); }
    writeFileSync(join(root, ".install.lock"), "99999999\n");
    expect(run(root, `install_lock_take "${root}" 0; cat "${root}/.install.lock"; install_lock_release "${root}"; ls -a "${root}"`).out).not.toContain(".install.lock");
  });

  test("main takes the lock and records known-good only after the health pass, and rsync keeps the keeper's files", () => {
    const src = readFileSync(INSTALL_SH, "utf8");
    const main = src.slice(src.indexOf("\nmain() {"));
    expect(main).toContain("install_lock_take");
    expect(main.indexOf("record_known_good")).toBeGreaterThan(main.indexOf('wait_for_url "http://127.0.0.1:${port}/" "MaiPai Home"'));
    for (const kept of ["--exclude=/.install.lock", "--exclude=/known-good.jsonl", "--exclude=/.keeper"]) expect(main).toContain(kept);
  });
});

describe("K2 pick_repair_tag", () => {
  const pick = (root: string, db: number) => run(root, `pick_repair_tag ${db} "${root}"`);
  test("database 187, installed 185, known-good 187 and 185 picks 187", () => {
    const root = fakeRoot({ code: 185, knownGood: [["v0.1.6", 187], ["v0.1.5", 185]] });
    expect(pick(root, 187).out.trim()).toBe("v0.1.6");
  });
  test("with no known-good match the newest published tag at or above the database wins", () => {
    const root = fakeRoot();
    writeFileSync(join(root, "published"), "v0.3.0\nv0.2.0\nv0.1.0\n");
    writeFileSync(join(root, "published-schema"), "v0.3.0 190\nv0.2.0 187\nv0.1.0 180\n");
    expect(pick(root, 187).out.trim()).toBe("v0.3.0");
  });
  test("nothing at or above 187 refuses with exit 3", () => {
    const root = fakeRoot({ knownGood: [["v0.1.5", 185]] });
    writeFileSync(join(root, "published"), "v0.1.5\n");
    writeFileSync(join(root, "published-schema"), "v0.1.5 185\n");
    const r = pick(root, 187);
    expect(r.code).toBe(3);
    expect(r.out.trim()).toBe("");
  });
});

describe("K3 install.sh --repair", () => {
  test("a restart that brings Home back stops there", () => {
    const root = fakeRoot();
    const r = repair(root, `launchctl() { echo "$*" >> "${root}/launchctl.log"; [ "$1" != kickstart ] || touch "${root}/answers"; return 0; }`);
    expect(r.code).toBe(0);
    expect(calls(root)).toContain("kickstart -k system/com.maipai.home");
    expect(result(root)).toContain("step=restart result=ok reinstalled=0");
  });

  test("a live install lock blocks every step", () => {
    const root = fakeRoot({ code: 185 });
    const live = Bun.spawn(["sleep", "20"]);
    try {
      writeFileSync(join(root, ".install.lock"), `${live.pid}\n`);
      expect(repair(root).code).toBe(75);
      expect(calls(root)).toBe("");
      expect(existsSync(join(root, "upgrade-backups"))).toBe(false);
    } finally { live.kill(); }
  });

  test("cleanup stops only this install's progress server", async () => {
    const root = fakeRoot();
    const mine = join(root, "scripts/lib/install-progress");
    const other = join(fakeRoot(), "scripts/lib/install-progress");
    for (const d of [mine, other]) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, "server.ts"), "setInterval(() => {}, 1000);\n"); }
    const a = Bun.spawn([process.execPath, join(mine, "server.ts")]);
    const b = Bun.spawn([process.execPath, join(other, "server.ts")]);
    try {
      await Bun.sleep(400);
      repair(root, "", { MAIPAI_REPAIR_STEPS: "cleanup" });
      await Promise.race([a.exited, Bun.sleep(3000)]);
      expect(a.killed || a.exitCode !== null || a.signalCode !== null).toBe(true);
      expect(b.exitCode).toBeNull();
      expect(b.signalCode).toBeNull();
    } finally { a.kill(); b.kill(); }
  });

  test("a schema-ahead database gets a verified copy and the matching version", () => {
    const root = fakeRoot({ code: 185, db: 187, knownGood: [["v0.1.6", 187]] });
    const before = dbBytes(root);
    const r = repair(root, `repair_install() { echo "$1 $2" > "${root}/installed-args"; touch "${root}/answers"; }`);
    expect(r.code).toBe(0);
    expect(readFileSync(join(root, "installed-args"), "utf8").trim()).toBe("v0.1.6 4567");
    expect(readdirSync(join(root, "upgrade-backups")).filter((n) => n.endsWith("-from-v0.1.5"))).toHaveLength(1);
    expect(dbBytes(root).equals(before)).toBe(true);
    expect(result(root)).toContain("step=reinstall result=ok reinstalled=1");
  });

  test("an unverified copy changes nothing", () => {
    const root = fakeRoot({ code: 185, db: 187, knownGood: [["v0.1.6", 187]] });
    mkdirSync(join(root, "upgrade-backups/20260101-000000-from-v0.1.0"), { recursive: true });
    const before = dbBytes(root);
    const r = repair(root, `snapshot_schema() { return 1; }\nrepair_install() { touch "${root}/reinstalled"; }`);
    expect(r.code).toBe(3);
    expect(existsSync(join(root, "reinstalled"))).toBe(false);
    expect(dbBytes(root).equals(before)).toBe(true);
    expect(readdirSync(join(root, "upgrade-backups"))).toEqual(["20260101-000000-from-v0.1.0"]);
    expect(result(root)).toContain("result=copy_unverified");
  });

  test("no version at or above the database changes nothing", () => {
    const root = fakeRoot({ code: 185, db: 187 });
    const r = repair(root, `repair_install() { touch "${root}/reinstalled"; }`);
    expect(r.code).toBe(3);
    expect(existsSync(join(root, "reinstalled"))).toBe(false);
    expect(existsSync(join(root, "upgrade-backups"))).toBe(false);
    expect(result(root)).toContain("result=no_matching_tag");
  });

  test("when reinstall is not allowed a schema-ahead database is only reported", () => {
    const root = fakeRoot({ code: 185, db: 187, knownGood: [["v0.1.6", 187]] });
    const r = repair(root, "", { MAIPAI_REPAIR_STEPS: "restart" });
    expect(r.code).toBe(1);
    expect(result(root)).toContain("result=schema_ahead");
  });

  test("a port held by another program is reported and nothing is killed", () => {
    const root = fakeRoot();
    writeFileSync(join(root, "port-held"), "");
    expect(repair(root).code).toBe(1);
    expect(result(root)).toContain("result=port_held");
  });

  test("a failing step stops a repair install, even inside an if", () => {
    const root = fakeRoot();
    writeFileSync(join(root, "broken.sh"), `set -euo pipefail\nfalse\ntouch "${root}/carried-on"\n`);
    const r = run(root, `export MAIPAI_REPAIR_SCRIPT="${root}/broken.sh"; if repair_install v0.1.6 4567; then echo installed; else echo failed; fi`);
    expect(r.out).toContain("failed");
    expect(existsSync(join(root, "carried-on"))).toBe(false);
  });

  test("a lock from before the last start is not a lock", () => {
    const root = fakeRoot();
    const live = Bun.spawn(["sleep", "20"]);
    try {
      writeFileSync(join(root, ".install.lock"), `${live.pid}\n`);
      utimesSync(join(root, ".install.lock"), new Date(0), new Date(0));
      expect(run(root, `install_lock_take "${root}" 0`).code).toBe(0);
    } finally { live.kill(); }
  });

  test("a repair neither waits for a login nor records the port as chosen, and an install lifts a stop's pause", () => {
    const src = readFileSync(INSTALL_SH, "utf8");
    expect(src).toContain('[ "${MAIPAI_REPAIR:-}" = "1" ] || exit 1');
    expect(src).toContain('[ "${MAIPAI_REPAIR:-}" = "1" ] || printf');
    expect(src).toContain('rm -f "${install_root}/.keeper/paused-until"');
  });

  test("a repair reinstall keeps the configured port and takes no second copy", () => {
    const src = readFileSync(INSTALL_SH, "utf8");
    expect(src).toContain('MAIPAI_REPAIR=1 MAIPAI_PORT="$2"');
    expect(src).toContain('[ "${MAIPAI_REPAIR:-}" = "1" ]');
  });
});

describe("K5 install and uninstall the keeper", () => {
  function place(os: string, extra: Record<string, string> = {}) {
    const root = fakeRoot();
    const out = mkdtempSync(join(tmpdir(), "keeper-place-"));
    dirs.push(out);
    mkdirSync(join(root, "scripts/keeper"), { recursive: true });
    writeFileSync(join(root, "scripts/keeper/maipai-home-keeper"), "#!/bin/sh\n");
    writeFileSync(join(root, "scripts/maipai-pro" + "mote"), "#!/bin/sh\n");
    const env = {
      KEEPER_BIN: join(out, "libexec/keeper"), KEEPER_HELPER_BIN: join(out, "libexec/helper"), KEEPER_PLIST: join(out, "keeper.plist"),
      KEEPER_UNIT: join(out, "keeper.service"), KEEPER_STATUS_DIR: join(out, "status"), ...extra,
    };
    const r = run(root, `systemctl() { echo "systemctl $*" >> "${root}/launchctl.log"; }\ninstall_keeper "${root}" ${os}`, env);
    return { root, out, env, r };
  }

  test("macOS gets the copy, the helper and a lint-clean plist, loaded once", () => {
    const { root, out, r } = place("darwin");
    expect(r.code).toBe(0);
    expect(existsSync(join(out, "libexec/keeper"))).toBe(true);
    expect(existsSync(join(out, "libexec/helper"))).toBe(true);
    const plist = readFileSync(join(out, "keeper.plist"), "utf8");
    expect(plist).toContain("com.maipai.home-keeper");
    expect(plist).toContain("<key>KeepAlive</key><true/>");
    expect(plist).toContain("<key>ThrottleInterval</key><integer>60</integer>");
    if (Bun.which("plutil")) expect(Bun.spawnSync(["plutil", "-lint", join(out, "keeper.plist")]).exitCode).toBe(0);
    expect(calls(root)).toContain("bootstrap system");
  });

  test("a repair reinstall replaces the files without unloading the running keeper", () => {
    const { root, r } = place("darwin", { MAIPAI_REPAIR: "1" });
    expect(r.code).toBe(0);
    expect(calls(root)).toBe("");
  });

  test("Linux gets a unit beside maipai-home", () => {
    const { root, out } = place("linux");
    expect(readFileSync(join(out, "keeper.service"), "utf8")).toContain("Restart=always");
    expect(calls(root)).toContain("systemctl enable");
  });

  test("uninstall removes what install placed", () => {
    const { root, out, env } = place("darwin");
    expect(run(root, "uninstall_keeper darwin", env).code).toBe(0);
    expect(existsSync(join(out, "libexec/keeper"))).toBe(false);
    expect(existsSync(join(out, "keeper.plist"))).toBe(false);
    expect(readFileSync(join(repo, "scripts/uninstall.sh"), "utf8")).toContain("uninstall_keeper");
  });
});

describe("K8 the narrowed sudo rule", () => {
  test("the rule names four forms and no bare wildcard", () => {
    const r = Bun.spawnSync(["bash", "-c", `grep -E '^line=' "${repo}/scripts/install-pro""mote.sh"`]);
    const line = r.stdout.toString();
    expect(line).toContain("${binary} --check");
    expect(line).toContain("${binary} --rollback,");
    expect(line).toContain("${binary} --rollback *");
    expect(line).toContain("${binary} [0-9a-f]*");
    expect(line).not.toContain("${binary} *\"");
    expect(line).not.toContain("--repair");
  });

  test("visudo accepts the rule", () => {
    if (!Bun.which("visudo") && !existsSync("/usr/sbin/visudo")) return;
    const dir = mkdtempSync(join(tmpdir(), "keeper-sudo-"));
    dirs.push(dir);
    const file = join(dir, "rule");
    const r = Bun.spawnSync(["bash", "-c", `SUDO_USER=sage; binary=/usr/local/libexec/x; eval "$(grep -E '^line=' "${repo}/scripts/install-pro""mote.sh")"; printf '%s\\n' "$line" > "${file}"; /usr/sbin/visudo -cf "${file}"`]);
    expect(r.exitCode).toBe(0);
  });
});
