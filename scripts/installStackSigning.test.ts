// STACK-SIGN-01 and STACK-WAIT-01 (2026-11-29): every Stack rebuild was a new program to macOS, so its "may this program read files on a
// removable volume" answer was lost and the prompt held the Stack's first read of the model drive until someone clicked Allow; the installer
// then gave up on /healthz after about two minutes. These tests sign real binaries with the local identity (macOS only, in a scratch
// keychain) and drive the health wait with a Stack that never answers.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALL_SH } from "./installFixtures";

setDefaultTimeout(60_000);
const bash = (cmd: string, env: Record<string, string> = {}) => {
  const result = Bun.spawnSync(["bash", "-c", `source "${INSTALL_SH}"; ${cmd}`], { env: { ...process.env, ...env } });
  return { stdout: result.stdout.toString(), stderr: result.stderr.toString(), exitCode: result.exitCode };
};
const requirementOf = (binary: string): string => {
  const result = Bun.spawnSync(["codesign", "-d", "-r-", binary]);
  return (result.stdout.toString() + result.stderr.toString()).split("\n").find((line) => line.startsWith("designated =>")) ?? "";
};

describe.skipIf(process.platform !== "darwin")("sign_stack_binary (macOS)", () => {
  test("two different builds signed here get the same designated requirement, so a permission given once survives a rebuild", () => {
    const dir = mkdtempSync(join(tmpdir(), "maipai-stack-sign-"));
    try {
      const signing = join(dir, "signing"), first = join(dir, "build-1"), second = join(dir, "build-2");
      // Two genuinely different programs stand in for two Stack builds.
      copyFileSync("/bin/echo", first); copyFileSync("/bin/cat", second);
      const one = bash(`sign_stack_binary darwin "${first}"`, { MAIPAI_SIGNING_DIR: signing });
      expect(one.exitCode).toBe(0);
      expect(one.stdout).toContain("Signed the Stack with this computer's own MaiPai signing identity");
      const two = bash(`sign_stack_binary darwin "${second}"`, { MAIPAI_SIGNING_DIR: signing });
      expect(two.stdout).toContain("Signed the Stack");
      const requirement = requirementOf(first);
      expect(requirement).toContain('identifier "ai.maipai.stack"');
      expect(requirement).toContain("certificate leaf = H\"");
      expect(requirementOf(second)).toBe(requirement);
      // The signed copy still runs.
      expect(Bun.spawnSync([first, "still runs"]).stdout.toString().trim()).toBe("still runs");
      // The keychain password file is owner-only.
      expect((Bun.spawnSync(["stat", "-f", "%Lp", join(signing, "keychain-pass")]).stdout.toString().trim())).toBe("600");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("without root and without MAIPAI_SIGNING_DIR it does nothing; on Linux it does nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "maipai-stack-sign-skip-"));
    try {
      const binary = join(dir, "bin"); copyFileSync("/bin/echo", binary);
      const before = requirementOf(binary);
      if (process.getuid?.() !== 0) expect(bash(`unset MAIPAI_SIGNING_DIR; sign_stack_binary darwin "${binary}"`).stdout).toBe("");
      expect(bash(`sign_stack_binary linux "${binary}"`, { MAIPAI_SIGNING_DIR: join(dir, "s") }).stdout).toBe("");
      expect(requirementOf(binary)).toBe(before);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

test("a signing failure keeps the basic signature and says what to click", () => {
  const dir = mkdtempSync(join(tmpdir(), "maipai-stack-sign-fail-"));
  try {
    const binary = join(dir, "bin"); writeFileSync(binary, "", { mode: 0o755 });
    const out = bash(`codesign() { case "$1" in --verify) return 0;; esac; return 1; }; security() { return 1; }; sign_stack_binary darwin "${binary}"`, { MAIPAI_SIGNING_DIR: join(dir, "s") });
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain("click Allow on the Mac's screen");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("install_stack_service signs the Stack right after the quarantine step", () => {
  const source = require("node:fs").readFileSync(INSTALL_SH, "utf8") as string;
  expect(source).toContain('clear_quarantine_and_sign "$os" "$stack_dir" "$binary"\n  sign_stack_binary "$os" "$binary"');
});

describe("the Stack health wait (STACK-WAIT-01)", () => {
  const run = (env: Record<string, string>, curl = "curl() { echo \"curl $*\" >> \"$CALLS\"; return 28; }") => {
    const root = mkdtempSync(join(tmpdir(), "maipai-stack-wait-"));
    mkdirSync(join(root, "stack"));
    writeFileSync(join(root, "stack", "maipai-stack-darwin-arm64"), "", { mode: 0o755 });
    const calls = join(root, "calls.log"); writeFileSync(calls, "");
    try {
      const started = Date.now();
      const result = bash(`CALLS="${calls}"; STACK_PORT_BASE=8770; find_console_user() { echo marlow; }; chown() { return 0; }; clear_quarantine_and_sign() { :; }; sign_stack_binary() { :; }; sleep() { :; }; find_free_port() { echo 8771; }; port_in_use() { return 1; }; stack_answers_on() { return 1; }; ${curl}; run_as_console_user() { shift 2; echo "run $*" >> "${calls}"; return 0; }; install_stack_service "${root}" "${root}/bun" darwin arm64 no`, env);
      return { ...result, seconds: (Date.now() - started) / 1000, calls: require("node:fs").readFileSync(calls, "utf8") as string };
    } finally { rmSync(root, { recursive: true, force: true }); }
  };

  test("the wait is by the clock with a per-try limit, and the failure names the permission prompt and a sleeping drive", () => {
    const out = run({ STACK_HEALTH_WAIT_SECONDS: "2" });
    expect(out.exitCode).toBe(1);
    expect(out.seconds).toBeGreaterThanOrEqual(1);
    expect(out.stdout).toContain("did not answer /healthz in time");
    expect(out.stdout).toContain("click Allow");
    expect(out.stdout).toContain("asleep or unplugged");
    expect(out.calls).toContain("curl -sf -m 5 http://127.0.0.1:8771/healthz");
  });

  test("the default wait is 15 minutes, not a count of tries", () => {
    const source = require("node:fs").readFileSync(INSTALL_SH, "utf8") as string;
    expect(source).toContain('wait_seconds="${STACK_HEALTH_WAIT_SECONDS:-900}"');
    expect(source).not.toContain("max_tries=40");
  });

  test("a Stack that answers late is accepted", () => {
    const out = run({ STACK_HEALTH_TRIES: "10" }, 'curl() { echo "curl $*" >> "$CALLS"; case "$*" in *healthz*) [ "$(grep -c healthz "$CALLS")" -ge 7 ] && return 0; return 28;; esac; return 0; }; (cd() { :; }; true)');
    expect(out.stdout).toContain("MaiPai Stack is running at http://127.0.0.1:8771");
    expect(out.stdout).toContain("Asking its service to start");
  });

  test("wait_for_url gives each try its own time limit", () => {
    const out = bash('curl() { echo "curl $*"; return 0; }; wait_for_url http://127.0.0.1:1/healthz Test 1');
    expect(out.stdout).toContain("curl -sf -m 5 -o /dev/null http://127.0.0.1:1/healthz");
  });
});
