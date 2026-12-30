import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEPS = join(import.meta.dir, "lib", "deps.sh");

/** A two-workspace checkout with a stand-in `bun` that only logs what it was asked to do. */
function fixture(bunExit = 0) {
  const root = mkdtempSync(join(tmpdir(), "deps-preflight-"));
  for (const ws of ["backend", "frontend"]) {
    mkdirSync(join(root, ws), { recursive: true });
    writeFileSync(join(root, ws, "package.json"), "{}\n");
  }
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "bun"), `#!/usr/bin/env bash\necho "$PWD $*" >> "${root}/bun.log"\nexit ${bunExit}\n`);
  chmodSync(join(root, "bin", "bun"), 0o755);
  const run = () => Bun.spawnSync(["bash", "-c", `source "${DEPS}" && deps_preflight "${root}"`], { env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  return { root, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

describe("deps_preflight", () => {
  test("installs a stale workspace, says so, and leaves a current one alone", () => {
    const f = fixture();
    try {
      let r = f.run();
      expect(r.exitCode).toBe(0);
      expect(r.stdout.toString()).toContain("backend dependencies are stale");
      expect(r.stdout.toString()).toContain("frontend dependencies are stale");
      rmSync(join(f.root, "bun.log"));
      r = f.run();
      expect(r.exitCode).toBe(0);
      expect(r.stdout.toString()).not.toContain("stale");
      expect(existsSync(join(f.root, "bun.log"))).toBe(false);
    } finally { f.cleanup(); }
  });

  test("a failed install stops the check and says what to do", () => {
    const f = fixture(1);
    try {
      const r = f.run();
      expect(r.exitCode).not.toBe(0);
      expect(r.stderr.toString()).toContain("fix the install and run the check again");
    } finally { f.cleanup(); }
  });
});
