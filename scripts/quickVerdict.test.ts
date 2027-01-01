import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isInert, plan, rank } from "./quick-verdict";

const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function repo(): { dir: string; commit: (files: Record<string, string>) => string } {
  const dir = mkdtempSync(join(tmpdir(), "quick-verdict-"));
  made.push(dir);
  const git = (...args: string[]) => Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).stdout.toString().trim();
  git("init", "-q");
  mkdirSync(join(dir, "scripts/gate"), { recursive: true });
  mkdirSync(join(dir, "backend/src"), { recursive: true });
  copyFileSync(join(import.meta.dir, "test-changed.sh"), join(dir, "scripts/test-changed.sh"));
  writeFileSync(join(dir, "scripts/test-changed.map"), "");
  const commit = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text);
    git("add", "-A");
    git("commit", "-qm", "c", "--allow-empty");
    return git("rev-parse", "HEAD");
  };
  return { dir, commit };
}

const verdict = (dir: string, base: string, also = "", env: Record<string, string> = {}) => {
  const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "quick-verdict.ts"), "--root", dir, "--base", base, "--also", also], { env: { ...process.env, ...env } });
  return { code: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
};
const passing = 'import { test } from "bun:test";\ntest("ok", () => {});\n';
const failing = 'import { expect, test } from "bun:test";\ntest("no", () => expect(1).toBe(2));\n';

describe("quick verdict", () => {
  test("docs and markdown are inert, code is not", () => {
    expect(["docs/dev/code-map.md", "docs/a.png", "README.md"].every(isInert)).toBe(true);
    expect(["backend/src/a.ts", "scripts/ship.sh", "scripts/gate/flakes.json"].some(isInert)).toBe(false);
  });

  test("serial files run last and bench files never", () => {
    const got = plan(["backend/tests/b.test.ts", "backend/tests/a.test.ts", "backend/tests/c.test.ts", "backend/tests/a.test.ts"], {
      serial: { backend: [{ file: "tests/a.test.ts" }] },
      bench: { backend: [{ file: "tests/c.test.ts" }] },
    });
    expect(got).toEqual({ parallel: ["backend/tests/b.test.ts"], serial: ["backend/tests/a.test.ts"] });
  });

  test("a docs-only range runs nothing", () => {
    const { dir, commit } = repo();
    const base = commit({ "backend/src/a.ts": "export const a = 1;\n" });
    commit({ "README.md": "x\n" });
    const got = verdict(dir, base);
    expect(got.code).toBe(0);
    expect(got.out).toContain("the verdict before this stands");
  });

  test("a change runs the tests that cover it, and a red one is named the way the watcher reads it", () => {
    const { dir, commit } = repo();
    const base = commit({ "backend/src/a.ts": "export const a = 1;\n", "backend/src/a.test.ts": failing, "backend/src/other.test.ts": failing });
    commit({ "backend/src/a.ts": "export const a = 2;\n" });
    const got = verdict(dir, base);
    expect(got.code).toBe(1);
    expect(got.out).toContain("== leg: backend (exit 1,");
    expect(got.out).toContain("shard: failing files: src/a.test.ts\n");
    expect(got.out).not.toContain("other.test.ts");
  });

  test("red-last, smoke and changed files run before the rest, and script tests last", () => {
    const first = new Set(["scripts/a.test.ts"]);
    const order = ["scripts/b.test.ts", "frontend/src/c.test.ts", "backend/d.test.ts", "scripts/a.test.ts"].sort((a, b) => rank(a, first) - rank(b, first));
    expect(order).toEqual(["scripts/a.test.ts", "backend/d.test.ts", "frontend/src/c.test.ts", "scripts/b.test.ts"]);
  });

  test("a range too big for the budget ends on time and names what it left to the nightly", () => {
    const { dir, commit } = repo();
    const slow = 'import { test } from "bun:test";\ntest("slow", async () => { await Bun.sleep(15000); }, 20000);\n';
    const base = commit({ "backend/src/other.test.ts": passing });
    commit({ "backend/src/a.ts": "export const a = 1;\n", "backend/src/a.test.ts": passing, "backend/src/z.test.ts": slow });
    const started = Date.now();
    const got = verdict(dir, base, "backend/src/other.test.ts", { MAIPAI_QUICK_BUDGET_SECONDS: "5", MAIPAI_QUICK_WORKERS: "1" });
    expect(Date.now() - started).toBeLessThan(13_000);
    expect(got.code).toBe(0);
    expect(got.out).toContain("left to the nightly: 1 files: backend/src/z.test.ts");
    expect(got.out).not.toContain("failing files");
  }, 30_000);

  test("what was red last time runs again, even on a docs-only range", () => {
    const { dir, commit } = repo();
    const base = commit({ "backend/src/other.test.ts": passing });
    commit({ "README.md": "x\n" });
    const got = verdict(dir, base, "backend/src/other.test.ts");
    expect(got.code).toBe(0);
    expect(got.out).toContain("quick: PASS 1 test files");
  });
});
