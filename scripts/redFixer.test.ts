import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as fixtures from "./tests/landerFixtures";
const { scratch, main, env, git, setup, cleanup } = fixtures.createLanderFixtures();

// RED-FIXER-01 (PREP-39): a red on main starts a fixer by itself. It tries the local coder, then Codex, judges the diff itself (no weakened
// test, no protected file), reruns the failing files, lands, and after two failed attempts reverts the culprit or raises one line.
const data = () => join(scratch, "watch-data");
const wt = () => join(scratch, "redfix-wt");
const out = (name: string) => join(data(), "fixer", name);
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
let base = "";
let sha = "";

function red(culprit: string, files = "scripts/a.test.ts") {
  mkdirSync(join(data(), "reds"), { recursive: true });
  writeFileSync(join(data(), "reds", `${sha}.md`), `# Main test failure: ${sha}\n\n- Main SHA: \`${sha}\`\n- Culprit: \`${culprit}\` (broke it)\n- Failing files: ${files}\n\n## Last 60 lines\n\n(fail) a\n`);
}
function fixer(modes: { local?: string; codex?: string; api?: string }, sub = "run", over: Record<string, string> = {}) {
  const stub = (lane: string) => `bash ${join(scratch, "coder.sh")} ${lane}`;
  const r = Bun.spawnSync(["bash", join(main, "scripts", "red-fixer.sh"), sub, ...(sub === "run" ? [sha] : [])], {
    cwd: main, stdout: "pipe", stderr: "pipe",
    env: { ...env, MAIPAI_WATCH_DATA: data(), MODE_local: modes.local ?? "nothing", MODE_codex: modes.codex ?? "nothing", MODE_api: modes.api ?? "nothing",
      MAIPAI_REDFIX_WORKTREE_CMD: `git -C ${main} worktree add -q --detach ${wt()} ${sha} && echo ${wt()}`,
      MAIPAI_REDFIX_LOCAL_CMD: stub("local"), MAIPAI_REDFIX_CODEX_CMD: stub("codex"), MAIPAI_REDFIX_API_CMD: stub("api"),
      MAIPAI_REDFIX_TEST_CMD: 'test "$(cat src.txt)" = fixed',
      MAIPAI_REDFIX_LAND_CMD: `git diff --name-only ${sha} HEAD > ${join(scratch, "landed.txt")} && git log -1 --format=%s | cut -d: -f1 >> ${join(scratch, "landed.txt")}`, ...over } as Record<string, string>,
  });
  return { status: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}
const landed = () => read(join(scratch, "landed.txt"));
const needs = () => read(out("needs-coordinator.md"));
const calls = () => read(join(scratch, "calls"));

beforeAll(() => {
  setup();
  copyFileSync(join(import.meta.dir, "red-fixer.sh"), join(main, "scripts", "red-fixer.sh"));
  mkdirSync(join(main, "backend", "src", "lib"), { recursive: true }); mkdirSync(join(main, "scripts"), { recursive: true });
  writeFileSync(join(main, "backend", "src", "lib", "safetyGate.ts"), "gate\n");
  writeFileSync(join(main, "src.txt"), "fixed\n");
  writeFileSync(join(main, "scripts", "a.test.ts"), "test('a', async () => {\n  await sleep(5);\n  expect(1).toBe(1);\n});\n");
  git(main, "add", "-A"); git(main, "commit", "-qm", "fixture"); base = git(main, "rev-parse", "HEAD");
  writeFileSync(join(scratch, "coder.sh"), `#!/bin/bash
echo "$1" >> ${join(scratch, "calls")}
v="MODE_$1"; mode="\${!v}"
case "$mode" in
  fix) echo fixed > src.txt ;;
  wait-for-event) echo fixed > src.txt; printf "test('a', async () => {\\n  await done();\\n  expect(1).toBe(1);\\n});\\n" > scripts/a.test.ts ;;
  weaken) echo fixed > src.txt; printf "test('a', async () => {\\n  await sleep(5);\\n  expect(1).toBeDefined();\\n});\\n" > scripts/a.test.ts ;;
  skip) echo fixed > src.txt; printf "test.skip('a', async () => {\\n  await sleep(5);\\n  expect(1).toBe(1);\\n});\\n" > scripts/a.test.ts ;;
  delete) echo fixed > src.txt; rm scripts/a.test.ts ;;
  safety) echo fixed > src.txt; echo open >> backend/src/lib/safetyGate.ts ;;
  unavailable) echo "REFUSED: lane is out"; exit 75 ;;
  wrong) echo still > src.txt ;;
  nothing) : ;;
esac
`);
  chmodSync(join(scratch, "coder.sh"), 0o755);
}, 60_000);

// Each case starts from a main whose last commit broke src.txt.
function breakMain(extra?: () => void) {
  git(main, "reset", "-q", "--hard", base);
  writeFileSync(join(main, "src.txt"), "broken\n"); extra?.();
  git(main, "add", "-A"); git(main, "commit", "-qm", "break it"); sha = git(main, "rev-parse", "HEAD");
  red(sha);
}
afterEach(() => {
  Bun.spawnSync(["git", "-C", main, "worktree", "remove", "--force", wt()]);
  rmSync(data(), { recursive: true, force: true }); rmSync(join(scratch, "landed.txt"), { force: true }); rmSync(join(scratch, "calls"), { force: true });
});
afterAll(() => cleanup());

describe("red-fixer.sh", () => {
  test("the local coder fixes it: rerun green, committed and landed", () => {
    breakMain();
    const r = fixer({ local: "fix" });
    expect(r.status).toBe(0);
    expect(landed()).toContain("src.txt");
    expect(calls()).toBe("local\n");
    expect(read(out("results.jsonl"))).toContain('"result": "fixed"');
    expect(needs()).toBe("");
  }, 60_000);
  test("the real local lane names its files (pi-lane refuses an unscoped run) and never asks for Max", () => {
    breakMain();
    const bin = join(scratch, "bin"); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "pi-lane"), `#!/bin/bash\necho "model=$PI_LANE_MODEL $*" > ${join(scratch, "pi-args")}\necho fixed > src.txt\n`);
    writeFileSync(join(bin, "coord"), "#!/bin/bash\nexit 0\n");
    chmodSync(join(bin, "pi-lane"), 0o755); chmodSync(join(bin, "coord"), 0o755);
    fixer({}, "run", { MAIPAI_REDFIX_LOCAL_CMD: "", PATH: `${bin}:${process.env.PATH}` });
    const args = read(join(scratch, "pi-args"));
    expect(args).toContain("model=maipai-coder ");
    expect(args).toContain("--edit scripts/a.test.ts");
    expect(landed()).toContain("src.txt");
  }, 60_000);
  test("local fails or is unavailable: Codex is next", () => {
    breakMain();
    fixer({ local: "unavailable", codex: "fix" });
    expect(calls()).toBe("local\ncodex\n");
    expect(landed()).toContain("src.txt");
  }, 60_000);
  test("a test may be made to wait for its event", () => {
    breakMain();
    fixer({ local: "wait-for-event" });
    expect(landed()).toContain("scripts/a.test.ts");
  }, 60_000);
  for (const mode of ["weaken", "skip", "delete", "safety"]) {
    test(`a proposal that does '${mode}' is rejected, never landed as written`, () => {
      breakMain();
      fixer({ local: mode, codex: mode });
      expect(landed()).not.toContain("safetyGate");
      expect(landed()).not.toContain("a.test.ts");
      expect(read(out("fixer.log"))).toContain("attempt rejected");
      expect(read(out("results.jsonl"))).not.toContain('"result": "fixed"');
    }, 60_000);
  }
  test("two failed attempts revert the culprit and land the revert", () => {
    breakMain();
    fixer({ local: "wrong", codex: "wrong" });
    expect(landed()).toContain("Revert");
    expect(read(out("results.jsonl"))).toContain('"result": "reverted"');
  }, 60_000);
  test("an unsafe revert (a pin) raises one line instead", () => {
    breakMain(() => writeFileSync(join(main, "package.json"), "{}\n"));
    fixer({ local: "wrong", codex: "wrong" });
    expect(landed()).toBe("");
    expect(needs().trim().split("\n")).toHaveLength(1);
    // the same red again is not attempted a second time
    rmSync(join(scratch, "calls"), { force: true });
    fixer({ local: "fix" });
    expect(calls()).toBe("");
  }, 60_000);
  test("no coder starts when reverting the culprit changes nothing: one line is raised", () => {
    breakMain();
    writeFileSync(join(main, "unrelated.txt"), "x\n"); git(main, "add", "-A"); git(main, "commit", "-qm", "unrelated");
    sha = git(main, "rev-parse", "HEAD"); red(sha);
    fixer({ local: "fix" });
    expect(calls()).toBe("");
    expect(landed()).toBe("");
    expect(needs()).toContain("does not turn any failing file green");
  }, 60_000);
  test("one fixer at a time", () => {
    breakMain();
    mkdirSync(out("lock"), { recursive: true }); writeFileSync(join(out("lock"), "pid"), `${process.pid}\n`);
    const r = fixer({ local: "fix" });
    expect(r.status).toBe(0);
    expect(calls()).toBe("");
    expect(fixer({}, "status").out).toContain("running");
  }, 60_000);
  test("pipeline.sh status shows the fixer (the watcher's start is proved in watcherResults.test.ts)", () => {
    expect(read(join(import.meta.dir, "pipeline.sh"))).toContain("red-fixer.sh");
  });
});
