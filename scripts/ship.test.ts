import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const scratch = mkdtempSync(join(tmpdir(), "maipai-ship-"));
const origin = join(scratch, "origin.git"), main = join(scratch, "main"), live = join(scratch, "live");
const data = join(scratch, "ship-data"), watch = join(scratch, "watch"), shipScript = join(import.meta.dir, "ship.sh");
function git(dir: string, ...args: string[]) { const out = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" }); if (out.status !== 0) throw new Error("git " + args.join(" ") + " failed: " + out.stderr); return out.stdout.trim(); }
let sha = ""; const baseEnv: Record<string, string> = {};
function run(args: string[] = [], env: Record<string, string> = {}) { return spawnSync("bash", [join(main, "scripts", "ship.sh"), ...args], { cwd: main, encoding: "utf8", timeout: 60_000, env: { ...process.env, ...baseEnv, ...env } }); }
beforeAll(() => {
  spawnSync("git", ["init", "--bare", "--initial-branch=main", origin]); spawnSync("git", ["clone", origin, main]);
  git(main, "config", "user.name", "Ship Test"); git(main, "config", "user.email", "ship@example.test");
  mkdirSync(join(main, "scripts"), { recursive: true }); copyFileSync(shipScript, join(main, "scripts", "ship.sh"));
  writeFileSync(join(main, "file.txt"), "fixture\n"); mkdirSync(join(main, "backend", "src", "lib"), { recursive: true }); writeFileSync(join(main, "backend", "src", "lib", "shipHealth.ts"), "// the hub reports its own health facts\n"); git(main, "add", "."); git(main, "commit", "-m", "fixture main"); git(main, "push", "-u", "origin", "main"); sha = git(main, "rev-parse", "HEAD");
  git(main, "tag", "-a", "v0.0.1", "-m", "v0.0.1", sha); git(main, "push", "origin", "v0.0.1");
  mkdirSync(live, { recursive: true }); writeFileSync(join(live, ".installed-tag"), "v0.0.1\n"); mkdirSync(watch, { recursive: true });
  const promote = join(scratch, "fake-promote");
  writeFileSync(promote, "#!/usr/bin/env bash\nset -e\necho \"$*\" >> '" + join(scratch, "promote.calls") + "'\nif [[ \"$1\" == --check ]]; then echo ok; exit 0; fi\nif [[ -f '" + join(scratch, "promote.old") + "' && \"$1\" == --rollback && $# == 2 ]]; then exit 64; fi\nif [[ -f '" + join(scratch, "promote.fail") + "' ]]; then exit 1; fi\nif [[ \"$1\" == --rollback ]]; then echo v0.0.1 > '" + join(live, ".installed-tag") + "'; rm -f '" + join(scratch, "health.fail") + "'; else echo \"sha-\${1:0:7}\" > '" + join(live, ".installed-tag") + "'; fi\n");
  chmodSync(promote, 0o755);
  writeFileSync(join(scratch, "health-check"), "#!/usr/bin/env bash\n[[ ! -f '" + join(scratch, "health.fail") + "' ]]\n"); chmodSync(join(scratch, "health-check"), 0o755);
  writeFileSync(join(scratch, "publish"), "#!/usr/bin/env bash\nprintf '%s\\n' \"$@\" >> '" + join(scratch, "publish.calls") + "'\nwhile (($#)); do if [[ \"$1\" == --notes-file ]]; then echo \"$2\" > '" + join(scratch, "publish.notes.path") + "'; cat \"$2\" > '" + join(scratch, "publish.notes") + "'; shift 2; else shift; fi; done\n"); chmodSync(join(scratch, "publish"), 0o755);
  Object.assign(baseEnv, { MAIPAI_SHIP_BUSY_CMD: "echo 0", MAIPAI_SHIP_GUI_CHECK: "true", MAIPAI_SHIP_DATA: data, MAIPAI_WATCH_DATA: watch, MAIPAI_SHIP_LIVE: live, MAIPAI_PROMOTE_BIN: promote, MAIPAI_SHIP_SUDO: "", MAIPAI_SHIP_STOP_DEV_CMD: "true", MAIPAI_SHIP_HEALTH_CMD: join(scratch, "health-check"), MAIPAI_SHIP_HEALTH_TIMEOUT: "1", MAIPAI_SHIP_MIGRATIONS_CMD: "echo 3", MAIPAI_PUBLISH_CMD: join(scratch, "publish") + " TAG NOTES", MAIPAI_LAND_GIT_ENV: "", MAIPAI_HUB_LOCK_PATH: join(scratch, "not-running.lock"), MAIPAI_SHIP_WEB_PORT: "45991", MAIPAI_SHIP_PLIST: join(scratch, "no-plist") });
});
describe("ship pipeline", () => {
  // Each test starts from a hub on the previous release, so a test that promotes does not make the next one a no-op "already live".
  beforeEach(() => { writeFileSync(join(live, ".installed-tag"), "v0.0.1\n"); });
  // SHIP-FIX-1 (2026-12-16): the install closed data/ to other accounts, the health check read 0 and rolled back a good install.
  test.each([
    ["the hub reports them", '{"schema_version":187,"migrations":3,"apps_refused":0}', 0],
    ["the hub reports fewer migrations than before", '{"schema_version":1,"migrations":1,"apps_refused":0}', 1],
    ["the hub reports a refused app", '{"schema_version":187,"migrations":3,"apps_refused":1}', 1],
  ] as const)("health passes with data/ closed only when the facts are good: %s", async (_name, facts, status) => {
    const factsFile = join(scratch, "facts.json"); writeFileSync(factsFile, '{"schema_version":187,"migrations":3,"apps_refused":0}');
    const server = Bun.spawn(["bun", "-e", `const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(r) { const p = new URL(r.url).pathname; if (p === "/api/health/ship") return new Response(require("node:fs").readFileSync(process.env.FACTS_FILE)); return new Response(p === "/healthz" ? '{"ok":true}' : "home"); } }); console.log(s.port);`], { env: { ...process.env, FACTS_FILE: factsFile }, stdout: "pipe" });
    const port = new TextDecoder().decode((await server.stdout.getReader().read()).value).trim();
    const closedLive = join(scratch, "closed-live"), dir = join(closedLive, "data");
    rmSync(closedLive, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    writeFileSync(join(closedLive, ".installed-tag"), "v0.0.1\n"); writeFileSync(`${closedLive}.live-hub`, "");
    spawnSync("sqlite3", [join(dir, "hub.db"), "create table __drizzle_migrations(id); create table people(id); insert into __drizzle_migrations values (1),(2),(3)"]);
    const promote = join(scratch, "closing-promote");
    writeFileSync(promote, `#!/usr/bin/env bash\nif [[ "$1" == --check ]]; then echo ok; exit 0; fi\nif [[ "$1" == --rollback ]]; then echo v0.0.1 > '${closedLive}/.installed-tag'; else echo "sha-\${1:0:7}" > '${closedLive}/.installed-tag'; chmod 000 '${dir}'; echo '${facts}' > '${factsFile}'; fi\n`); chmodSync(promote, 0o755);
    try {
      const out = run([sha, "--before-green"], { MAIPAI_SHIP_LIVE: closedLive, MAIPAI_PROMOTE_BIN: promote, MAIPAI_SHIP_HEALTH_CMD: "", MAIPAI_SHIP_MIGRATIONS_CMD: "", MAIPAI_SHIP_WEB_URL: `http://127.0.0.1:${port}/`, MAIPAI_SHIP_STACK_URL: `http://127.0.0.1:${port}/healthz`, MAIPAI_SHIP_LOCK: join(scratch, "closed-lock.d") });
      expect(out.status).toBe(status);
      expect(readFileSync(join(closedLive, ".installed-tag"), "utf8").trim()).toBe(status === 0 ? `sha-${sha.slice(0, 7)}` : "v0.0.1");
    } finally { server.kill(); if (existsSync(dir)) chmodSync(dir, 0o755); }
  }, 60_000);
  test("a new version that answers on another port than expected is up: no rollback, and the mismatch is reported", async () => {
    const server = Bun.spawn(["bun", "-e", `const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(r) { const p = new URL(r.url).pathname; if (p === "/api/health/ship") return new Response('{"migrations":3,"apps_refused":0}'); return new Response(p === "/healthz" ? '{"ok":true}' : "home"); } }); console.log(s.port);`], { stdout: "pipe" });
    const port = new TextDecoder().decode((await server.stdout.getReader().read()).value).trim();
    const plist = join(scratch, "drift.plist"), calls = join(scratch, "drift.calls");
    const xml = (p: string) => `<dict><key>PORT</key><string>${p}</string></dict>`;
    writeFileSync(plist, xml("1"));
    const promote = join(scratch, "drifting-promote");
    writeFileSync(promote, `#!/usr/bin/env bash\nif [[ "$1" == --check ]]; then echo ok; exit 0; fi\necho "$*" >> '${calls}'\necho "sha-\${1:0:7}" > '${join(live, ".installed-tag")}'\necho '${xml(port)}' > '${plist}'\n`); chmodSync(promote, 0o755);
    try {
      const out = run([sha, "--before-green"], { MAIPAI_PROMOTE_BIN: promote, MAIPAI_SHIP_PLIST: plist, MAIPAI_SHIP_WEB_URL: "", MAIPAI_SHIP_HEALTH_CMD: "", MAIPAI_SHIP_MIGRATIONS_CMD: "", MAIPAI_SHIP_STACK_URL: `http://127.0.0.1:${port}/healthz`, MAIPAI_SHIP_LOCK: join(scratch, "drift-lock.d") });
      expect(out.status).toBe(0);
      expect(out.stdout).toContain(`Home is up on port ${port}, not 3000`);
      expect(readFileSync(calls, "utf8")).not.toContain("--rollback");
    } finally { server.kill(); }
  }, 60_000);
  test("the install moves the Stack to another port: the ship follows stack/.port and does not roll back", async () => {
    const server = Bun.spawn(["bun", "-e", `const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(r) { const p = new URL(r.url).pathname; if (p === "/api/health/ship") return new Response('{"migrations":3,"apps_refused":0}'); return new Response(p === "/healthz" ? '{"ok":true}' : "home"); } }); console.log(s.port);`], { stdout: "pipe" });
    const port = new TextDecoder().decode((await server.stdout.getReader().read()).value).trim();
    const movedLive = join(scratch, "moved-live"), calls = join(scratch, "moved.calls");
    rmSync(movedLive, { recursive: true, force: true }); mkdirSync(join(movedLive, "stack"), { recursive: true });
    writeFileSync(join(movedLive, ".installed-tag"), "v0.0.1\n"); writeFileSync(join(movedLive, "stack", ".port"), "1\n");
    const promote = join(scratch, "stack-moving-promote");
    writeFileSync(promote, `#!/usr/bin/env bash\nif [[ "$1" == --check ]]; then echo ok; exit 0; fi\necho "$*" >> '${calls}'\nif [[ "$1" == --rollback ]]; then echo v0.0.1 > '${movedLive}/.installed-tag'; exit 0; fi\necho "sha-\${1:0:7}" > '${movedLive}/.installed-tag'\necho '${port}' > '${movedLive}/stack/.port'\n`); chmodSync(promote, 0o755);
    try {
      const out = run([sha, "--before-green"], { MAIPAI_SHIP_LIVE: movedLive, MAIPAI_PROMOTE_BIN: promote, MAIPAI_SHIP_WEB_URL: `http://127.0.0.1:${port}/`, MAIPAI_SHIP_STACK_URL: "", MAIPAI_SHIP_HEALTH_CMD: "", MAIPAI_SHIP_MIGRATIONS_CMD: "", MAIPAI_SHIP_LOCK: join(scratch, "moved-lock.d") });
      expect(out.status).toBe(0);
      expect(readFileSync(calls, "utf8")).not.toContain("--rollback");
      expect(readFileSync(join(movedLive, ".installed-tag"), "utf8").trim()).toBe(`sha-${sha.slice(0, 7)}`);
    } finally { server.kill(); }
  }, 60_000);
  test("a refused rollback says the new version was left in place", () => {
    const promote = join(scratch, "refusing-promote");
    writeFileSync(promote, `#!/usr/bin/env bash\nif [[ "$1" == --check ]]; then echo ok; exit 0; fi\nif [[ "$1" == --rollback ]]; then exit 3; fi\nexit 1\n`); chmodSync(promote, 0o755);
    const out = run([sha, "--before-green"], { MAIPAI_PROMOTE_BIN: promote, MAIPAI_SHIP_LOCK: join(scratch, "refused-lock.d") });
    expect(out.status).toBe(1);
    expect(out.stdout).toContain("Rollback refused");
    expect(out.stdout).toContain("left in place");
  }, 60_000);
  test("status says no deploy is running and reports the live tag and hub", () => {
    const out = run(["status"], { MAIPAI_SHIP_HEALTH_CMD: "true", MAIPAI_SHIP_LOCK: join(scratch, "no-such-lock") });
    expect(out.status).toBe(0); expect(out.stdout).toContain("deploy: none running"); expect(out.stdout).toContain("live tag v0.0.1"); expect(out.stdout).toContain("hub answering: yes");
  }, 60_000);
  test("status reports a ship in progress and a hub that is not answering", () => {
    const sleeper = spawnSync("bash", ["-c", "sleep 30 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).stdout.trim();
    const lock = join(scratch, "status-lock.d"); mkdirSync(lock, { recursive: true }); writeFileSync(join(lock, "pid"), sleeper); writeFileSync(join(lock, "what"), "sha-abc1234 from test pid 1");
    try {
      const out = run(["status"], { MAIPAI_SHIP_HEALTH_CMD: "false", MAIPAI_SHIP_LOCK: lock });
      expect(out.status).toBe(0); expect(out.stdout).toContain("deploy: IN PROGRESS"); expect(out.stdout).toContain("sha-abc1234"); expect(out.stdout).toContain("hub answering: no"); expect(out.stdout).toContain("wait for it");
    } finally { spawnSync("kill", [sleeper]); rmSync(lock, { recursive: true, force: true }); }
  }, 60_000);
  test("HOST-GUARD-09: does not start under memory pressure; nothing is stopped and the exit is 75", () => {
    mkdirSync(join(main, "scripts", "lib"), { recursive: true }); copyFileSync(join(import.meta.dir, "lib", "hostmem.sh"), join(main, "scripts", "lib", "hostmem.sh"));
    const calls = join(scratch, "promote.calls"); const before = existsSync(calls) ? readFileSync(calls, "utf8") : "";
    try {
      const out = run([sha, "--before-green"], { MAIPAI_HOSTMEM_PRESSURE: "2" });
      expect(out.status).toBe(75); expect(out.stderr).toContain("Ship deferred: this Mac is under memory pressure (level 2)");
      expect(existsSync(calls) ? readFileSync(calls, "utf8") : "").toBe(before);
    } finally { rmSync(join(main, "scripts", "lib"), { recursive: true, force: true }); }
  }, 60_000);
  test("refuses on a Mac without the live-hub marker", () => {
    const out = run([sha, "--before-green"], { MAIPAI_SHIP_LIVE: "", MAIPAI_SHIP_MARKER: join(scratch, "no-such-marker") });
    expect(out.status).toBe(1); expect(out.stderr).toContain("not marked as the live hub"); expect(out.stderr).toContain("sudo touch");
  }, 60_000);
  test("uses the durable marker beside the replaceable install directory", () => {
    const marker = `${live}.live-hub`;
    writeFileSync(marker, "");
    try {
      const out = run([sha, "--before-green", "--dry-run"], { MAIPAI_SHIP_MARKER: "" });
      expect(out.status).toBe(0); expect(out.stdout).toContain(`live=${live}`);
    } finally { rmSync(marker, { force: true }); }
  }, 60_000);
  test("rejects side branch commits before calling helper", () => {
    git(main, "checkout", "-b", "side"); writeFileSync(join(main, "side.txt"), "side\n"); git(main, "add", "."); git(main, "commit", "-m", "side"); const side = git(main, "rev-parse", "HEAD"); git(main, "checkout", "main");
    const out = run([side, "--before-green"]); expect(out.status).toBe(1); expect(out.stderr).toContain("not on origin/main"); expect(existsSync(join(scratch, "promote.calls"))).toBe(false);
  }, 60_000);
  test("refuses a commit that is landed but not on GitHub main yet, and says why, but ships one that is", () => {
    git(main, "checkout", "-b", "landed-not-pushed"); writeFileSync(join(main, "landed.txt"), "landed\n"); git(main, "add", "."); git(main, "commit", "-m", "landed, outbox not done"); const landed = git(main, "rev-parse", "HEAD"); git(main, "checkout", "main");
    git(main, "update-ref", "refs/pipeline/main", landed);
    try {
      const out = run([landed, "--before-green"]); expect(out.status).toBe(1); expect(out.stderr).toContain("landed but not on GitHub main yet"); expect(out.stderr).toContain("pipeline.sh status"); expect(out.stderr).not.toContain("land it first");
      const onGithub = run([sha, "--before-green", "--dry-run"]); expect(onGithub.status).toBe(0);
    } finally { git(main, "update-ref", "-d", "refs/pipeline/main"); }
  }, 60_000);
  test("FAST-TIER-01: in direct mode a red quick verdict refuses the ship, a green one is named, --before-green skips the wait", () => {
    const quick = join(watch, "quick"); mkdirSync(quick, { recursive: true });
    mkdirSync(join(main, "scripts", "lib"), { recursive: true }); copyFileSync(join(import.meta.dir, "lib", "mode.sh"), join(main, "scripts", "lib", "mode.sh"));
    rmSync(join(watch, "green", sha), { force: true });
    try {
      writeFileSync(join(quick, sha), "red\n");
      const refused = run([sha, "--reinstall"], { MAIPAI_MODE: "direct", MAIPAI_SHIP_VERDICT_SECONDS: "0" });
      expect(refused.status).toBe(1); expect(refused.stderr).toContain("quick"); expect(refused.stderr).toContain("--before-green");
      const skipped = run([sha, "--before-green", "--dry-run"], { MAIPAI_MODE: "direct" });
      expect(skipped.status).toBe(0);
      writeFileSync(join(quick, sha), "green\n");
      const dry = run([sha, "--dry-run"], { MAIPAI_MODE: "direct" });
      expect(dry.status).toBe(0);
    } finally { rmSync(quick, { recursive: true, force: true }); }
  });
  test("NIGHTLY-LOCK-01: a ship does not wait for a watcher that says it cannot answer", () => {
    mkdirSync(join(main, "scripts", "lib"), { recursive: true }); copyFileSync(join(import.meta.dir, "lib", "mode.sh"), join(main, "scripts", "lib", "mode.sh"));
    rmSync(join(watch, "green", sha), { force: true });
    writeFileSync(join(watch, "watcher.pid"), `${process.pid}\n`);
    writeFileSync(join(watch, "cannot-answer"), "memory pressure\n");
    try {
      const out = run([sha, "--reinstall"], { MAIPAI_MODE: "direct", MAIPAI_SHIP_VERDICT_SECONDS: "20" });
      expect(out.stdout).toContain("the watcher cannot answer now (memory pressure); not waiting");
      expect(out.stdout).not.toContain("waiting up to");
      expect(out.status).toBe(0);
    } finally { rmSync(join(watch, "cannot-answer"), { force: true }); rmSync(join(watch, "watcher.pid"), { force: true }); }
  }, 60_000);
  test("requires a green marker or records the before-green override", () => {
    const missing = run([sha]); expect(missing.status).toBe(1); expect(missing.stderr).toContain("--before-green");
    mkdirSync(join(watch, "green"), { recursive: true }); writeFileSync(join(watch, "green", sha), "green\n"); const green = run([sha]); if (green.status !== 0) throw new Error(green.stderr + green.stdout); expect(green.status).toBe(0); expect(green.stdout).toContain("shipped:");
    rmSync(join(watch, "green", sha)); const override = run([sha, "--before-green", "--reinstall"]); expect(override.status).toBe(0); expect(readFileSync(join(data, "shipped.jsonl"), "utf8")).toContain('"before_green":true');
  }, 60_000);
  test("pending checked safety ancestor blocks even before-green and clears after watcher green", () => {
    const wanted = join(watch, "t2-wanted"); mkdirSync(wanted, { recursive: true });
    writeFileSync(join(wanted, sha), "wt/safety\nbackend/src/db/migrations/9999_test.sql\n2026-11-14T00:00:00Z\n");
    const blocked = run([sha, "--before-green", "--dry-run"]);
    expect(blocked.status).toBe(1); expect(blocked.stderr).toContain("safety change whose tests have not passed yet (branch wt/safety)");
    mkdirSync(join(main, "scripts", "lib"), { recursive: true }); copyFileSync(join(import.meta.dir, "lib", "mode.sh"), join(main, "scripts", "lib", "mode.sh"));
    const direct = run([sha, "--before-green", "--dry-run"], { MAIPAI_MODE: "direct" });
    expect(direct.status).toBe(0); expect(direct.stderr).toContain("DIRECT mode ships it"); // run first, checked after: a pending watcher suite warns, never blocks
    rmSync(join(wanted, sha));
    const green = run([sha, "--before-green", "--dry-run"]); expect(green.status).toBe(0);
  }, 60_000);
  test("success promotes full SHA and records shipped", () => {
    writeFileSync(join(watch, "green", sha), "green\n"); const out = run([sha]); expect(out.status).toBe(0); expect(readFileSync(join(scratch, "promote.calls"), "utf8")).toContain(sha); expect(readFileSync(join(data, "shipped.jsonl"), "utf8")).toContain('"result":"shipped"'); expect(out.stdout).toContain("shipped:");
  }, 60_000);
  test("DIRECT-FAST-03: direct mode leaves the installer a one-shot skip-the-data-copy request for this commit; gated and unset modes leave none; it is gone afterwards", () => {
    const f = join(scratch, "ship-direct-file"), seen = join(scratch, "direct.seen");
    const spy = join(scratch, "spy-promote");
    writeFileSync(spy, "#!/usr/bin/env bash\nif [[ \"$1\" == --check ]]; then echo ok; exit 0; fi\nif [[ -f '" + f + "' ]]; then echo \"present $(cat '" + f + "')\" >> '" + seen + "'; else echo absent >> '" + seen + "'; fi\necho \"sha-${1:0:7}\" > '" + join(live, ".installed-tag") + "'\n"); chmodSync(spy, 0o755);
    mkdirSync(join(main, "scripts", "lib"), { recursive: true }); copyFileSync(join(import.meta.dir, "lib", "mode.sh"), join(main, "scripts", "lib", "mode.sh"));
    mkdirSync(join(watch, "green"), { recursive: true }); writeFileSync(join(watch, "green", sha), "green\n");
    rmSync(seen, { force: true });
    try {
      const base = { MAIPAI_PROMOTE_BIN: spy, MAIPAI_SHIP_DIRECT_FILE: f };
      const direct = run([sha, "--reinstall"], { ...base, MAIPAI_MODE: "direct" }); expect(direct.status).toBe(0);
      expect(direct.stdout).toContain("asking the installer to skip the data copy");
      writeFileSync(join(live, ".installed-tag"), "v0.0.1\n");
      const gated = run([sha, "--reinstall"], { ...base, MAIPAI_MODE: "gated" }); expect(gated.status).toBe(0);
      writeFileSync(join(live, ".installed-tag"), "v0.0.1\n");
      writeFileSync(f, "stale-leftover 1\n"); // a leftover from an earlier run must not reach a non-direct install
      const unset = run([sha, "--reinstall"], { ...base, MAIPAI_MODE: "" }); expect(unset.status).toBe(0);
      const lines = readFileSync(seen, "utf8").trim().split("\n");
      expect(lines[0]).toMatch(new RegExp("^present " + sha + " \\d+$"));
      expect(lines.slice(1)).toEqual(["absent", "absent"]);
      expect(existsSync(f)).toBe(false);
    } finally { rmSync(join(main, "scripts", "lib"), { recursive: true, force: true }); rmSync(f, { force: true }); }
  }, 60_000);
  test("FLOOR-3: the install waits while someone is talking with a robot, and goes on when the conversation ends or the wait is up", () => {
    mkdirSync(join(watch, "green"), { recursive: true }); writeFileSync(join(watch, "green", sha), "green\n");
    const mark = join(scratch, "floor.asked"); rmSync(mark, { force: true });
    // The first question finds the floor open, the second finds it closed.
    const ends = run([sha, "--reinstall"], { MAIPAI_SHIP_FLOOR_CMD: `if [[ -f '${mark}' ]]; then echo 0; else touch '${mark}'; echo 1; fi`, MAIPAI_SHIP_FLOOR_WAIT: "30" });
    expect(ends.status).toBe(0); expect(ends.stderr).toContain("someone is talking with a robot; waiting for that conversation to end"); expect(ends.stderr).not.toContain("installing anyway");
    writeFileSync(join(live, ".installed-tag"), "v0.0.1\n");
    const never = run([sha, "--reinstall"], { MAIPAI_SHIP_FLOOR_CMD: "echo 1", MAIPAI_SHIP_FLOOR_WAIT: "0" });
    expect(never.status).toBe(0); expect(never.stderr).toContain("still talking with a robot after 0s; installing anyway");
    writeFileSync(join(live, ".installed-tag"), "v0.0.1\n");
    const silent = run([sha, "--reinstall"], { MAIPAI_SHIP_FLOOR_CMD: "false" }); // a hub that does not answer is not waited for
    expect(silent.status).toBe(0); expect(silent.stderr).not.toContain("talking with a robot");
  }, 120_000);
  test("DIRECT-FAST-07: direct mode does not wait for engine jobs when the Stack will stay running; gated, unset and any doubt keep the wait", () => {
    mkdirSync(join(main, "scripts", "lib"), { recursive: true }); copyFileSync(join(import.meta.dir, "lib", "mode.sh"), join(main, "scripts", "lib", "mode.sh"));
    mkdirSync(join(watch, "green"), { recursive: true }); writeFileSync(join(watch, "green", sha), "green\n");
    const base = { MAIPAI_SHIP_BUSY_CMD: "echo 2", MAIPAI_SHIP_QUIET_WAIT: "0" };
    const go = (env: Record<string, string>) => { writeFileSync(join(live, ".installed-tag"), "v0.0.1\n"); return run([sha, "--reinstall"], { ...base, ...env }); };
    try {
      const stays = go({ MAIPAI_MODE: "direct", MAIPAI_SHIP_STACK_STAYS_CMD: "true" });
      expect(stays.status).toBe(0); expect(stays.stdout).toContain("the Stack stays running through this install; not waiting for engine jobs (2 running)"); expect(stays.stderr).not.toContain("still running");
      const restarts = go({ MAIPAI_MODE: "direct", MAIPAI_SHIP_STACK_STAYS_CMD: "false" });
      expect(restarts.stderr).toContain("2 engine job(s) are still running"); expect(restarts.stdout).not.toContain("not waiting");
      const noCheck = go({ MAIPAI_MODE: "direct" }); // the commit has no installer to ask: wait as before
      expect(noCheck.stderr).toContain("2 engine job(s) are still running");
      const gated = go({ MAIPAI_MODE: "gated", MAIPAI_SHIP_STACK_STAYS_CMD: "true" });
      expect(gated.stderr).toContain("2 engine job(s) are still running"); expect(gated.stdout).not.toContain("not waiting");
      const unset = go({ MAIPAI_MODE: "", MAIPAI_SHIP_STACK_STAYS_CMD: "true" });
      expect(unset.stderr).toContain("2 engine job(s) are still running");
    } finally { rmSync(join(main, "scripts", "lib"), { recursive: true, force: true }); }
  }, 120_000);
  test("health failure rolls back", () => {
    writeFileSync(join(watch, "green", sha), "green\n"); writeFileSync(join(scratch, "health.fail"), "bad"); const out = run([sha]); expect(out.status).toBe(1);
    expect(readFileSync(join(scratch, "promote.calls"), "utf8")).toContain(sha + "\n--rollback"); expect(readFileSync(join(data, "shipped.jsonl"), "utf8")).toContain('"result":"rolled_back"'); expect(out.stdout).toContain("rolled back to v0.0.1");
  }, 60_000);
  test("(d) the rollback goes to the release that was live when the ship began", () => {
    rmSync(join(scratch, "promote.calls"), { force: true });
    writeFileSync(join(live, ".installed-tag"), "v0.0.7\n"); writeFileSync(join(watch, "green", sha), "green\n"); writeFileSync(join(scratch, "health.fail"), "bad");
    const out = run([sha]); expect(out.status).toBe(1);
    expect(readFileSync(join(scratch, "promote.calls"), "utf8")).toContain("--rollback v0.0.7\n"); expect(readFileSync(join(data, "shipped.jsonl"), "utf8")).toContain('"before_tag":"v0.0.7"');
  }, 60_000);
  test("an older root helper that refuses a tag still rolls back, the plain way", () => {
    rmSync(join(scratch, "promote.calls"), { force: true });
    writeFileSync(join(live, ".installed-tag"), "v0.0.7\n"); writeFileSync(join(watch, "green", sha), "green\n"); writeFileSync(join(scratch, "health.fail"), "bad"); writeFileSync(join(scratch, "promote.old"), "x");
    try { const out = run([sha]); expect(out.status).toBe(1); const calls = readFileSync(join(scratch, "promote.calls"), "utf8"); expect(calls).toContain("--rollback v0.0.7\n"); expect(calls.trimEnd().endsWith("--rollback")).toBe(true); expect(out.stdout).not.toContain("Rollback failed"); expect(readFileSync(join(data, "shipped.jsonl"), "utf8")).toContain('"result":"rolled_back"'); }
    finally { rmSync(join(scratch, "promote.old"), { force: true }); }
  }, 60_000);
  test("(e) a rollback that worked says the hub answers and never says it failed", () => {
    writeFileSync(join(watch, "green", sha), "green\n"); writeFileSync(join(scratch, "health.fail"), "bad");
    const out = run([sha]); expect(out.status).toBe(1); expect(out.stdout).toContain("rolled back to v0.0.1; hub answers"); expect(out.stdout).not.toContain("Rollback failed"); expect(out.stdout).not.toContain("unknown");
  }, 60_000);
  test("a failed rollback names the real data directory, not unknown", () => {
    writeFileSync(join(watch, "green", sha), "green\n"); writeFileSync(join(scratch, "promote.fail"), "x");
    try { const out = run([sha]); expect(out.status).toBe(1); expect(out.stdout).toContain("Rollback failed"); expect(out.stdout).toContain(`data directory ${live}/data`); expect(out.stdout).not.toContain("unknown"); }
    finally { rmSync(join(scratch, "promote.fail"), { force: true }); }
  }, 60_000);
  test("a promote that stopped before the install (exit 75) is not rolled back", () => {
    rmSync(join(scratch, "promote.calls"), { force: true });
    writeFileSync(join(watch, "green", sha), "green\n");
    const p75 = join(scratch, "promote75"); writeFileSync(p75, "#!/usr/bin/env bash\necho \"$*\" >> '" + join(scratch, "promote.calls") + "'\nif [[ \"$1\" == --check ]]; then echo ok; exit 0; fi\nexit 75\n"); chmodSync(p75, 0o755);
    const out = run([sha, "--before-green"], { MAIPAI_PROMOTE_BIN: p75 }); expect(out.status).toBe(1);
    expect(readFileSync(join(scratch, "promote.calls"), "utf8")).not.toContain("--rollback"); expect(out.stdout).toContain("aborted before the install started"); expect(readFileSync(join(data, "shipped.jsonl"), "utf8")).toContain("aborted_before_install");
  }, 60_000);
  test("a commit that is already live and answering is not promoted again, unless asked", () => {
    const calls = () => (existsSync(join(scratch, "promote.calls")) ? readFileSync(join(scratch, "promote.calls"), "utf8") : "");
    rmSync(join(scratch, "health.fail"), { force: true });
    writeFileSync(join(live, ".installed-tag"), `sha-${sha.slice(0, 7)}\n`);
    const before = calls();
    const same = run([sha, "--before-green"]);
    expect(same.status).toBe(0); expect(same.stdout).toContain("already live"); expect(calls()).toBe(before);
    const forced = run([sha, "--before-green", "--reinstall"]);
    expect(forced.status).toBe(0); expect(calls().length).toBeGreaterThan(before.length);
  }, 60_000);
  test("the same commit with a hub that is not answering is still installed, as a repair", () => {
    const calls = () => (existsSync(join(scratch, "promote.calls")) ? readFileSync(join(scratch, "promote.calls"), "utf8") : "");
    writeFileSync(join(live, ".installed-tag"), `sha-${sha.slice(0, 7)}\n`); writeFileSync(join(scratch, "health.fail"), "bad");
    const before = calls();
    run([sha, "--before-green"]);
    expect(calls().length).toBeGreaterThan(before.length);
    rmSync(join(scratch, "health.fail"), { force: true });
  }, 60_000);
  test("refuses a stale local next tag and reports how to remove it", () => {
    git(main, "tag", "-a", "v0.0.2", "-m", "v0.0.2", sha);
    const out = run([sha, "--tag"]);
    expect(out.status).toBe(1); expect(out.stderr).toContain("local tag v0.0.2 points at " + sha.slice(0, 7)); expect(out.stderr).toContain('"fixture main"'); expect(out.stderr).toContain("git tag -d v0.0.2"); expect(git(origin, "tag", "--list", "v0.0.2")).toBe("");
    git(main, "tag", "-d", "v0.0.2");
  }, 60_000);
  test("tag publishes next patch and refuses an existing next tag", () => {
    writeFileSync(join(watch, "green", sha), "green\n"); const out = run([sha, "--tag"]); expect(out.status).toBe(0); expect(git(origin, "rev-parse", "refs/tags/v0.0.2^{}")).toBe(sha); expect(readFileSync(join(scratch, "publish.calls"), "utf8")).toContain("v0.0.2"); expect(out.stdout).toContain("tagged v0.0.2");
    const next = run([sha, "--tag"]); expect(next.status).toBe(0); expect(git(origin, "rev-parse", "refs/tags/v0.0.3^{}")).toBe(sha);
  }, 60_000);
  test("tag writes notes from landed commits when CHANGELOG has no release section", () => {
    git(main, "checkout", "main");
    writeFileSync(join(main, "first.txt"), "first\n"); git(main, "add", "first.txt"); git(main, "commit", "-m", "first landed change");
    writeFileSync(join(main, "second.txt"), "second\n"); git(main, "add", "second.txt"); git(main, "commit", "-m", "second landed change");
    const target = git(main, "rev-parse", "HEAD"); git(main, "push", "origin", "main");
    writeFileSync(join(watch, "green", target), "green\n");
    const out = run([target, "--tag"]);
    expect(out.status).toBe(0); expect(out.stdout).toContain("notes: 2 landed commits");
    const args = readFileSync(join(scratch, "publish.calls"), "utf8"); expect(args).toContain("--notes-file"); expect(args).toContain("v0.0.4");
    const notes = readFileSync(join(scratch, "publish.notes"), "utf8").trim().split("\n");
    expect(notes[0]).toContain("Release v0.0.4, cut from commit " + target.slice(0, 7) + " live on the hub on ");
    expect(notes.slice(1)).toEqual(["- first landed change", "- second landed change"]);
  }, 60_000);
  test("dry run prints plan and never promotes", () => {
    const calls = join(scratch, "promote.calls"); rmSync(calls, { force: true }); const out = run([sha, "--before-green", "--dry-run"]); expect(out.status).toBe(0); expect(out.stdout).toContain("sha=" + sha); expect(out.stdout).toContain("before-green=yes"); expect(existsSync(calls)).toBe(false);
  }, 60_000);
  test("refuses other live data, allows explicit adoption, reports the finding in dry run, and keeps the clean case", () => {
    const otherData = join(scratch, "other-data"); mkdirSync(otherData, { recursive: true });
    writeFileSync(join(otherData, "hub.db"), "fixture");
    const lockPath = join(scratch, "hub.lock");
    writeFileSync(lockPath, JSON.stringify({ pid: 99999999, port: 3000, dataDir: otherData }));
    const injected = { MAIPAI_HUB_LOCK_PATH: lockPath, MAIPAI_SHIP_TEST_PID_ALIVE: "1", MAIPAI_SHIP_TEST_WEB_LISTENER: "1" };
    const refused = run([sha, "--before-green"], injected);
    expect(refused.status).toBe(1); expect(refused.stderr).toContain("empty Home"); expect(refused.stderr).toContain(otherData); expect(refused.stderr).toContain("Migrate the data");
    const dry = run([sha, "--before-green", "--dry-run"], injected);
    expect(dry.status).toBe(1); expect(dry.stderr).toContain("empty Home");
    const adopted = run([sha, "--before-green", "--adopt-empty-live"], injected);
    expect(adopted.status).toBe(0);
    const clean = run([sha, "--before-green", "--reinstall"], { MAIPAI_HUB_LOCK_PATH: join(scratch, "missing.lock") });
    expect(clean.status).toBe(0); expect(clean.stdout).toContain("shipped:");
  }, 60_000);
  test("refuses before stopping anything when the installer's data copy would be large, and an explicit flag allows it", () => {
    const dataDir = join(live, "data"); mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "records.bin"), "x".repeat(30_000));
    const env = { MAIPAI_SHIP_MAX_COPY_BYTES: "10000", MAIPAI_SNAPSHOT_SKIP_MIN: "1M", MAIPAI_HUB_LOCK_PATH: join(scratch, "missing.lock") };
    try {
      const refused = run([sha, "--before-green"], env);
      expect(refused.status).toBe(1); expect(refused.stderr).toContain("data copy"); expect(refused.stderr).toContain("Nothing was stopped");
      const dry = run([sha, "--before-green", "--dry-run"], env);
      expect(dry.status).toBe(1); expect(dry.stderr).toContain("data copy");
      const skipped = run([sha, "--before-green", "--dry-run"], { ...env, MAIPAI_SNAPSHOT_SKIP_MIN: "8k" });
      expect(skipped.status).toBe(0);
      const allowed = run([sha, "--before-green", "--allow-big-copy"], env);
      expect(allowed.status).toBe(0);
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  }, 60_000);
  test("a data folder the shipping user cannot read does not end the ship silently", () => {
    const dataDir = join(live, "data"); const locked = join(dataDir, "keys"); mkdirSync(locked, { recursive: true });
    writeFileSync(join(dataDir, "hub.db"), "x"); writeFileSync(join(locked, "secret"), "x"); chmodSync(locked, 0o000);
    try {
      const out = run([sha, "--before-green", "--dry-run"], { MAIPAI_HUB_LOCK_PATH: join(scratch, "missing.lock") });
      expect(out.status).toBe(0); expect(out.stdout).toContain("sha=");
    } finally { chmodSync(locked, 0o700); rmSync(dataDir, { recursive: true, force: true }); }
  }, 60_000);
  test("preflight names one-time setup when helper is missing", () => {
    const out = run([sha, "--before-green"], { MAIPAI_PROMOTE_BIN: join(scratch, "missing-helper") }); expect(out.status).toBe(2); expect(out.stderr).toContain("install-promote.sh");
  }, 60_000);
  test("refuses before stopping anything when the session has no desktop login", () => {
    const out = run([sha, "--before-green"], { MAIPAI_SHIP_GUI_CHECK: "false" });
    expect(out.status).toBe(1); expect(out.stderr).toContain("no desktop login"); expect(out.stderr).toContain("Nothing was stopped");
  }, 60_000);
  describe("one ship at a time", () => {
    const lockDir = () => join(data, "ship.lock.d");
    const calls = () => (existsSync(join(scratch, "promote.calls")) ? readFileSync(join(scratch, "promote.calls"), "utf8") : "");
    beforeEach(() => { rmSync(lockDir(), { recursive: true, force: true }); rmSync(join(scratch, "health.fail"), { force: true }); });
    test("a ship started while another holds the lock refuses after the wait, and installs nothing", () => {
      mkdirSync(lockDir(), { recursive: true }); writeFileSync(join(lockDir(), "pid"), String(process.pid)); writeFileSync(join(lockDir(), "what"), "sha-other from test");
      const before = calls(), out = run([sha, "--before-green", "--reinstall"], { MAIPAI_SHIP_LOCK_WAIT: "2" });
      expect(out.status).toBe(1); expect(out.stderr).toContain("another ship (sha-other from test) is still running"); expect(calls()).toBe(before); expect(existsSync(lockDir())).toBe(true);
    }, 60_000);
    test("a lock whose ship is gone is cleared and the ship goes ahead, then the lock is released", () => {
      mkdirSync(lockDir(), { recursive: true }); writeFileSync(join(lockDir(), "pid"), "99999999");
      const out = run([sha, "--before-green", "--reinstall"]);
      expect(out.status).toBe(0); expect(out.stderr).toContain("clearing its lock"); expect(out.stdout).toContain("shipped:"); expect(existsSync(lockDir())).toBe(false);
    }, 60_000);
    test("a live that already includes this commit needs no install", () => {
      writeFileSync(join(main, "later.txt"), "later\n"); git(main, "add", "."); git(main, "commit", "-m", "later commit"); git(main, "push", "origin", "main"); const later = git(main, "rev-parse", "HEAD");
      writeFileSync(join(live, ".installed-tag"), `sha-${later.slice(0, 7)}\n`);
      const before = calls(), out = run([sha, "--before-green"]);
      expect(out.status).toBe(0); expect(out.stdout).toContain("already runs"); expect(out.stdout).toContain("includes"); expect(calls()).toBe(before); expect(existsSync(lockDir())).toBe(false);
    }, 60_000);
    test("running engine jobs are waited for, then the install goes ahead and says what it interrupted", () => {
      const busy = join(scratch, "busy-cmd"); writeFileSync(busy, "#!/usr/bin/env bash\necho 2\n"); chmodSync(busy, 0o755);
      const out = run([sha, "--before-green", "--reinstall"], { MAIPAI_SHIP_BUSY_CMD: busy, MAIPAI_SHIP_QUIET_WAIT: "5" });
      expect(out.status).toBe(0); expect(out.stderr).toContain("waiting for 2 running engine job(s)"); expect(out.stderr).toContain("installing anyway"); expect(out.stdout).toContain("shipped:");
    }, 60_000);
  });
  test("SHIP-HOLD-01: a held hub refuses a real ship at the start, records it, and runs no helper", () => {
    const calls = join(scratch, "promote.calls"); const before = existsSync(calls) ? readFileSync(calls, "utf8") : "";
    const rows = () => (existsSync(join(data, "shipped.jsonl")) ? readFileSync(join(data, "shipped.jsonl"), "utf8") : "");
    const rowsBefore = rows();
    expect(run(["hold", "owner has not said yes"]).status).toBe(0);
    try {
      for (const args of [[sha, "--before-green"], [sha, "--tag"], ["main"]]) {
        const out = run(args);
        expect(out.status).toBe(3); expect(out.stderr).toContain("the hub is held"); expect(out.stderr).toContain("owner has not said yes"); expect(out.stderr).toContain("bash scripts/ship.sh release");
      }
      expect(existsSync(calls) ? readFileSync(calls, "utf8") : "").toBe(before);
      expect(rows().slice(rowsBefore.length).trim().split("\n").filter((l) => l.includes('"result":"refused_hold"')).length).toBe(3);
    } finally { run(["release"]); }
  }, 60_000);
  test("SHIP-HOLD-01: a held hub still runs a dry run, which says a real ship would be refused", () => {
    run(["hold", "dry run check"]);
    try {
      const out = run([sha, "--before-green", "--dry-run"]);
      expect(out.status).toBe(0); expect(out.stdout).toContain("plan: sha="); expect(out.stderr).toContain("A real ship would be refused");
    } finally { run(["release"]); }
  }, 60_000);
  test("SHIP-HOLD-01: hold, status and release round trip; a ship works again after release", () => {
    expect(existsSync(join(data, "HOLD"))).toBe(false);
    expect(run(["hold"]).status).toBe(2);
    const set = run(["hold", "wait for the owner"]); expect(set.status).toBe(0); expect(existsSync(join(data, "HOLD"))).toBe(true);
    const held = run(["status"], { MAIPAI_SHIP_HEALTH_CMD: "true", MAIPAI_SHIP_LOCK: join(scratch, "no-such-lock") });
    expect(held.stdout.split("\n").filter(Boolean)).toHaveLength(1); expect(held.stdout).toContain("HOLD:"); expect(held.stdout).toContain("wait for the owner");
    const rel = run(["release"]); expect(rel.status).toBe(0); expect(existsSync(join(data, "HOLD"))).toBe(false);
    const free = run(["status"], { MAIPAI_SHIP_HEALTH_CMD: "true", MAIPAI_SHIP_LOCK: join(scratch, "no-such-lock") });
    expect(free.stdout).not.toContain("HOLD"); expect(free.stdout).toContain("deploy: none running");
    const out = run([sha, "--before-green"]); expect(out.status).toBe(0); expect(out.stdout).toContain("shipped:");
  }, 60_000);
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
