// PREP-37: a ship puts the coding component (the agent adapters, the codex program, the sandbox tool, the secret scanner) on the hub,
// because a hub's service user has nothing in its own HOME. The Stack owns what it is (rules E1, E3); Home runs the Stack's step and
// points at the folder. The step itself is tested in the Stack.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

setDefaultTimeout(30_000);
const INSTALL_SH = join(import.meta.dir, "install.sh");
const installer = readFileSync(INSTALL_SH, "utf8");

function run(script: string) {
  const result = Bun.spawnSync(["bash", "-c", `source "${INSTALL_SH}"; ${script}`]);
  return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() };
}

describe("the coding component in a ship (PREP-37)", () => {
  test("runs the Stack's step into <install_root>/.coding with the hub's Bun, and a failure does not stop the upgrade", () => {
    const root = mkdtempSync(join(tmpdir(), "maipai-coding-"));
    try {
      mkdirSync(join(root, "stack", "scripts", "coding-component"), { recursive: true });
      writeFileSync(join(root, "stack", "scripts", "coding-component", "install.sh"), 'echo "step $1 $2"; exit 1\n');
      const result = run(`install_stack_coding ${root} "${root}/stack" /opt/hub/.bun/bin/bun`);
      expect(result.code).toBe(0);
      expect(result.out).toContain(`step ${root}/.coding /opt/hub/.bun/bin/bun`);
      expect(result.out).toContain("Run the installer again");
      expect(existsSync(join(root, ".coding.failed"))).toBe(true);
      expect(run(`install_stack_coding ${root} "${root}/older" /opt/hub/.bun/bin/bun`)).toEqual({ code: 0, out: "" });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("the Stack step runs while the Stack is being built, and a failed one forces that build once more", () => {
    const setup = installer.slice(installer.indexOf("\nsetup_stack() {"));
    expect(setup.indexOf('install_stack_coding "$install_root" "$source_dir" "$bun_bin"\n')).toBeGreaterThan(0);
    expect(setup).toContain('[ ! -f "${install_root}/.coding.failed" ]');
  });

  test("both service definitions point Home at it, and upgrades keep it", () => {
    expect(installer.split("<key>MAIPAI_ACP_DIR</key><string>${dir}/.coding</string>").length).toBe(2);
    expect(installer.split("Environment=MAIPAI_ACP_DIR=${dir}/.coding").length).toBe(2);
    expect(installer.split("${dir}/.coding/bin:${dir}/.deno/bin").length - 1).toBe(2);
    expect(installer).toContain("--exclude=/.coding");
  });

  test("Home holds no coding program's download address or checksum (rule E3)", () => {
    expect(installer).not.toMatch(/gitleaks\/releases|codex-acp@|claude-agent-acp@/);
  });
});
