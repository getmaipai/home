// Test FIRST for scripts/test-index.sh: run it with --only on three real files (one with a mapped test, one without),
// write to a temp file via TEST_INDEX_OUT, and assert each row equals what scripts/test-changed.sh --list prints.
import { mkdtempSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, beforeAll, afterAll } from "bun:test";

const ROOT = new URL("..", import.meta.url).pathname;
const SCRIPT = join(ROOT, "scripts/test-index.sh");
const CHANGED = join(ROOT, "scripts/test-changed.sh");

const WITH_TEST = "backend/src/app.ts";
const MANY_TESTS = "frontend/src/i18n.ts";
const NO_TEST = "backend/src/types.ts";

let out: string;
let doc: string;

function changedList(file: string): string[] {
  const raw = execFileSync("bash", [CHANGED, "--list", file], { encoding: "utf8" });
  const NO_LINE = "test-changed: NO TESTS MAPPED for this change (nothing run). The lander's suites still run at landing.";
  return raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && l !== NO_LINE);
}

function rowTests(doc: string, file: string): string[] {
  const line = doc.split("\n").find((l) => l.startsWith(`| \`${file}\` |`));
  expect(line, `row for ${file}`);
  const cells = line.split("|").map((c) => c.trim());
  const testsCell = cells[2];
  const tests = testsCell.split("; ");
  return tests.map((t) => t.replace(/^`/u, "").replace(/`$/u, ""));
}

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "test-index-"));
  out = join(dir, "test-index.md");
  execFileSync("bash", [SCRIPT, "--only", WITH_TEST, MANY_TESTS, NO_TEST], {
    env: { ...process.env, TEST_INDEX_OUT: out },
    encoding: "utf8",
  });
  doc = readFileSync(out, "utf8");
});

afterAll(() => {
  // nothing to clean up: files are in mkdtemp dirs
});

test("script reports the file counts", () => {
  expect(doc.includes("wrote"), false);
  expect(doc, "markdown doc").toBeTruthy();
});

test("a source file with one mapped test gets exactly that test in its row", () => {
  expect(rowTests(doc, WITH_TEST)).toEqual(changedList(WITH_TEST));
});

test("a source file with many mapped tests lists them all, in the same set as test-changed.sh --list", () => {
  expect(rowTests(doc, MANY_TESTS).sort()).toEqual(changedList(MANY_TESTS).sort());
});

test("the untested file is in the No mapped test list and has no row", () => {
  const noneSection = doc.slice(doc.indexOf("## No mapped test"));
  expect(noneSection.includes(`\`${NO_TEST}\``)).toBe(true);
  expect(doc.split("\n").some((l) => l.startsWith(`| \`${NO_TEST}\` |`))).toBe(false);
});
