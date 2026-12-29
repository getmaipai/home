// OPS-03: the keeper half of updating Home from the Updates page. The helper, the clock and the probe are stubs in a temp folder.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

setDefaultTimeout(60_000);
const repo = resolve(import.meta.dir, "..");
const KEEPER = join(repo, "scripts/keeper/maipai-home-keeper");
const PROMOTE = join(repo, "scripts/maipai-promote");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "self-update-keeper-"));
  dirs.push(root);
  mkdirSync(join(root, "data/local-app"), { recursive: true });
  mkdirSync(join(root, "status"), { recursive: true });
  writeFileSync(join(root, ".installed-tag"), "v0.1.5\n");
  writeFileSync(join(root, ".previous-tag"), "v0.1.4\n");
  writeFileSync(join(root, "up"), "");
  return root;
}
const ask = (root: string, line: string) => writeFileSync(join(root, "data/local-app/update-request"), `${line}\n`);

// The stub helper logs its arguments. "$root/plan" holds one line per call: "<exit code> <installed tag> <up|down> [untouched]".
// "untouched" is an installer that stopped before it replaced any file.
function tick(root: string, extra = "") {
  const prelude = `set -u; export KEEPER_ROOT="${root}" KEEPER_STATUS_DIR="${root}/status" KEEPER_BEAT=0.05 KEEPER_UPDATE_WAIT_TRIES=2 KEEPER_UPDATE_WAIT_SECONDS=0
source "${KEEPER}"
keeper_now() { echo 10000; }
keeper_probe() { [ -f "${root}/up" ]; }
keeper_installing() { [ -f "${root}/installing" ]; }
keeper_disabled() { false; }
keeper_home_age() { true; }
keeper_helper() {
  echo "$* from_keeper=\${MAIPAI_FROM_KEEPER:-}" >> "${root}/calls"
  local n rc tag state stage; n=$(wc -l < "${root}/calls" | tr -d ' ')
  read -r rc tag state stage < <(sed -n "\${n}p" "${root}/plan")
  echo "$tag" > "${root}/.installed-tag"
  [ "$stage" = untouched ] || touch "${root}/.upgrade-replaced"
  if [ "$state" = up ]; then touch "${root}/up"; else rm -f "${root}/up"; fi
  return "$rc"
}
${extra}
keeper_tick
`;
  const r = Bun.spawnSync(["bash", "-c", prelude], { stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}
const calls = (root: string) => existsSync(join(root, "calls")) ? readFileSync(join(root, "calls"), "utf8").trim().split("\n") : [];
const result = (root: string) => JSON.parse(readFileSync(join(root, "status/update-result.json"), "utf8"));
const plan = (root: string, ...lines: string[]) => writeFileSync(join(root, "plan"), `${lines.join("\n")}\n`);

describe("the keeper's update request", () => {
  test("the status file says this keeper can update", () => {
    const root = fixture();
    tick(root);
    expect(JSON.parse(readFileSync(join(root, "status/status.json"), "utf8")).updater).toBe(1);
  });

  test("a healthy update runs once, is recorded, and the request is gone", () => {
    const root = fixture();
    plan(root, "0 v0.1.6 up");
    ask(root, "update v0.1.6 10000");
    expect(tick(root).code).toBe(0);
    expect(calls(root)).toEqual(["--update v0.1.6 from_keeper=1"]);
    expect(result(root)).toMatchObject({ action: "update", from: "v0.1.5", to: "v0.1.6", result: "ok", at: 10000 });
    expect(existsSync(join(root, "data/local-app/update-request"))).toBe(false);
  });

  test("a new version that does not answer is rolled back to the one that ran", () => {
    for (const first of ["0 v0.1.6 down", "1 v0.1.5 down"]) {
      const root = fixture();
      plan(root, first, "0 v0.1.5 up");
      ask(root, "update v0.1.6 10000");
      tick(root);
      expect(calls(root).map((c) => c.split(" from_keeper")[0])).toEqual(["--update v0.1.6", "--rollback v0.1.5"]);
      expect(result(root).result).toBe("rolled_back");
    }
  });

  test("a failed update that left the old version answering is not rolled back", () => {
    const root = fixture();
    plan(root, "1 v0.1.5 up untouched");
    ask(root, "update v0.1.6 10000");
    tick(root);
    expect(calls(root)).toHaveLength(1);
    expect(result(root).result).toBe("failed_unchanged");
  });

  test("files were replaced but the installer failed: the old version comes back even though Home answers", () => {
    const root = fixture();
    plan(root, "1 v0.1.5 up", "0 v0.1.5 up");
    ask(root, "update v0.1.6 10000");
    tick(root);
    expect(calls(root)).toHaveLength(2);
    expect(result(root).result).toBe("rolled_back");
  });

  test("an installer that replaced nothing is never rolled back, so no old data copy comes back", () => {
    const root = fixture();
    writeFileSync(join(root, ".upgrade-replaced"), "");
    plan(root, "1 v0.1.5 down untouched");
    ask(root, "update v0.1.6 10000");
    tick(root);
    expect(calls(root)).toHaveLength(1);
    expect(result(root).result).toBe("rollback_failed");
  });

  test("a result left running by a restart is settled when the keeper starts", () => {
    const root = fixture();
    writeFileSync(join(root, "status/update-result.json"), '{"action":"update","from":"v0.1.5","to":"v0.1.6","result":"running","at":9000}\n');
    tick(root, "keeper_settle");
    expect(result(root)).toMatchObject({ result: "interrupted", to: "v0.1.6", from: "v0.1.5" });
  });

  test("an expired request is answered, not silently dropped", () => {
    const root = fixture();
    ask(root, "update v0.1.6 100");
    tick(root);
    expect(calls(root)).toEqual([]);
    expect(result(root).result).toBe("refused");
  });

  test("a rollback that also fails says so", () => {
    const root = fixture();
    plan(root, "0 v0.1.6 down", "1 v0.1.6 down");
    ask(root, "update v0.1.6 10000");
    tick(root);
    expect(result(root).result).toBe("rollback_failed");
  });

  test("go back runs the previous version only", () => {
    const root = fixture();
    plan(root, "0 v0.1.4 up");
    ask(root, "rollback v0.1.4 10000");
    tick(root);
    expect(calls(root)).toEqual(["--rollback v0.1.4 from_keeper=1"]);
    expect(result(root)).toMatchObject({ action: "rollback", result: "ok" });
  });

  test("an old, malformed, linked or unrecorded request is never run", () => {
    for (const line of ["update v0.1.6 100", "update main 10000", "update v0.1.6;reboot 10000", "wipe v0.1.6 10000", "rollback v0.0.1 10000", "update v0.1.6"]) {
      const root = fixture();
      ask(root, line);
      tick(root);
      expect(calls(root)).toEqual([]);
      expect(existsSync(join(root, "data/local-app/update-request"))).toBe(false);
    }
    const root = fixture();
    writeFileSync(join(root, "elsewhere"), "update v0.1.6 10000\n");
    symlinkSync(join(root, "elsewhere"), join(root, "data/local-app/update-request"));
    tick(root);
    expect(calls(root)).toEqual([]);
    expect(existsSync(join(root, "elsewhere"))).toBe(true);
  });

  test("while another installer runs, the request is answered busy and dropped", () => {
    const root = fixture();
    writeFileSync(join(root, "installing"), "");
    ask(root, "update v0.1.6 10000");
    tick(root);
    expect(calls(root)).toEqual([]);
    expect(result(root).result).toBe("busy");
  });
});

// The root helper's --update: the real script, with id, git and stat shadowed on PATH.
function helper(installed: string, tag: string, gitCase = "") {
  const dir = mkdtempSync(join(tmpdir(), "self-update-helper-"));
  dirs.push(dir);
  const bin = join(dir, "bin"), fix = join(dir, "fix"), root = join(dir, "root");
  mkdirSync(bin); mkdirSync(join(fix, "scripts"), { recursive: true }); mkdirSync(root);
  writeFileSync(join(root, ".installed-tag"), `${installed}\n`);
  writeFileSync(join(fix, "scripts", "install.sh"), `#!/usr/bin/env bash\necho "$*" >> '${join(dir, "install.calls")}'\n`);
  const tool = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  tool("id", "echo 0");
  tool("stat", "echo 0");
  tool("find", "exit 0");
  tool("git", `
case "$*" in
  ${gitCase}
  *" archive "*) exec tar -c -C '${fix}' scripts/install.sh ;;
  *" rev-parse "*) echo ${"a".repeat(40)} ;;
  *) exit 0 ;;
esac`);
  const r = Bun.spawnSync(["bash", PROMOTE, "--update", tag], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MAIPAI_INSTALL_ROOT: root } });
  return { code: r.exitCode, installs: existsSync(join(dir, "install.calls")) ? readFileSync(join(dir, "install.calls"), "utf8").trim() : "" };
}

describe("the root helper's --update", () => {
  test("a newer published tag on main runs that release's installer", () => {
    expect(helper("v0.1.5", "v0.1.6")).toEqual({ code: 0, installs: "--version v0.1.6" });
    expect(helper("v0.1.9", "v0.1.10").installs).toBe("--version v0.1.10");
    expect(helper("sha-0123abc", "v0.1.6").installs).toBe("--version v0.1.6");
  });
  test("an older or equal tag, a bad name, a tag off main and a commit ahead of the tag install nothing", () => {
    expect(helper("v0.1.5", "v0.1.4").installs).toBe("");
    expect(helper("v0.1.5", "v0.1.5").installs).toBe("");
    expect(helper("v0.1.5", "main")).toEqual({ code: 64, installs: "" });
    expect(helper("v0.1.5", "v0.1.6", `*"merge-base"*) exit 1 ;;`).installs).toBe("");
    expect(helper("sha-0123abc", "v0.1.6", `*"merge-base --is-ancestor 0123abc"*) exit 1 ;;`).installs).toBe("");
    expect(helper("", "v0.1.6").installs).toBe("");
  });
  test("an unreachable GitHub is not reported as another install running", () => {
    expect(helper("v0.1.5", "v0.1.6", `*" fetch "*|"clone "*) exit 1 ;;`).code).toBe(70);
  });
});
