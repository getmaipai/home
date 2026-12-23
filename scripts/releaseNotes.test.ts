import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { buildNote, MAX_BULLETS } from "./releaseNotes";

const subjects = [
  "feat(chat): CHAT-21 chips hide the repeated question (verify: code)",
  "fix(updates): UPD-04 the Updates page no longer shows a blank row after a restart (verify: code)",
  "Pin ui-v0.5.1002 (labelled Jump to latest that reaches the bottom)",
  "Generated: docs/dev/code-map.md (lander, for wt/amber-tiger-ops08-12)",
  "feat(ops): OPS-08 every answer records served_model, OPS-12 one frozen timeouts table with 15 call sites moved",
  "Faster photo search on big libraries, see backend/src/lib/photos.ts",
  "docs(ops): OPS-05 ready bar page",
  "Add a competitor audit comparison to the backlog",
];

describe("buildNote()", () => {
  const note = buildNote("v0.2.100", subjects);
  test("groups into New, Better and Fixed, in that order", () => {
    expect(note.indexOf("## New")).toBeGreaterThan(0);
    expect(note.indexOf("## Better")).toBeGreaterThan(note.indexOf("## New"));
    expect(note.indexOf("## Fixed")).toBeGreaterThan(note.indexOf("## Better"));
    expect(note).toContain("- Chips hide the repeated question.");
    expect(note).toMatch(/## Fixed\n\n- The Updates page no longer shows a blank row after a restart\./);
    expect(note).toContain("- Faster photo search on big libraries.");
  });
  test("strips work IDs, file names, backlog words and banned words", () => {
    expect(note).not.toMatch(/\b[A-Z]{2,}-\d+\b/);
    expect(note).not.toMatch(/\.(ts|tsx|sh|md)\b|\//);
    expect(note).not.toMatch(/audit|comparison|competitor|backlog|lander|verify|Pin ui|code-map/i);
    expect(note).toContain("Every answer records served model.");
  });
  test("drops pins, generated files and docs-only commits", () => {
    expect(note).not.toContain("Jump to latest");
    expect(note).not.toContain("ready bar");
  });
  test("caps the note at 12 bullets and drops repeats", () => {
    const many = Array.from({ length: 30 }, (_, i) => `Better handling of shared lists number ${i}`);
    const capped = buildNote("v0.2.101", [...many, ...many]);
    expect(capped.split("\n").filter((l) => l.startsWith("- ")).length).toBe(MAX_BULLETS);
  });
  test("an all-internal range still writes a calm note", () => {
    expect(buildNote("v0.2.102", ["Pin bot 0.2.43", "Generated: docs/x.md"])).toContain("Nothing to do on your side.");
  });
});

describe("scripts/release-notes.sh", () => {
  test("writes docs/releases/<tag>.md from a subjects file", () => {
    const dir = mkdtempSync(join(tmpdir(), "relnotes-"));
    const list = join(dir, "subjects.txt");
    writeFileSync(list, subjects.join("\n"));
    const r = spawnSync("bun", [join(import.meta.dir, "releaseNotes.ts"), "v0.2.99", "v0.2.100", "--subjects-file", list, "--out-dir", dir], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(readFileSync(join(dir, "v0.2.100.md"), "utf8")).toContain("## Fixed");
  });
  test("a bad tag says what to do", () => {
    const r = spawnSync("bun", [join(import.meta.dir, "releaseNotes.ts"), "v0.2.99", "main"], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Usage:");
  });
});
