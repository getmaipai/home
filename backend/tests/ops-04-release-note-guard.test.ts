// OPS-04 guard: every release carries a plain-words note, the ship step writes it, and the version label comes from the install record.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { releasesWithoutNote, releaseNoteFor, installedTag, __setReleaseNotesDirForTests, __setInstalledTagPathForTests } from "@/lib/updates";

const root = join(import.meta.dir, "../..");

describe("OPS-04 release notes guard", () => {
  test("a release without a note (missing or empty file) is flagged, a release with one is not", () => {
    const dir = mkdtempSync(join(tmpdir(), "ops04-notes-"));
    writeFileSync(join(dir, "v0.2.1.md"), "# v0.2.1\n\n## New\n\n- You can pin a chat.\n");
    writeFileSync(join(dir, "v0.2.2.md"), "  \n");
    expect(releasesWithoutNote(["v0.2.1", "v0.2.2", "v0.2.3", "not-a-tag"], dir)).toEqual(["v0.2.2", "v0.2.3"]);
  });

  test("the ship script writes the note right after it tags and before it publishes", () => {
    const ship = readFileSync(join(root, "scripts/ship.sh"), "utf8");
    const tagAt = ship.indexOf('git tag -a "$next"');
    const notesAt = ship.indexOf("ship-notes.sh");
    const publishAt = ship.indexOf('eval "$publish"');
    expect(tagAt).toBeGreaterThan(0);
    expect(notesAt).toBeGreaterThan(tagAt);
    expect(publishAt).toBeGreaterThan(notesAt);
  });

  test("a note the generator writes is the note the Updates page reads, and the label is the installed tag", () => {
    const dir = mkdtempSync(join(tmpdir(), "ops04-gen-"));
    const g = (...a: string[]) => spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
    g("init", "-q");
    g("commit", "--allow-empty", "-q", "-m", "start");
    g("tag", "v0.0.1");
    g("commit", "--allow-empty", "-q", "-m", "fix(chat): the chat no longer loses a draft after a restart");
    g("tag", "v0.0.2");
    const out = join(dir, "out");
    const r = spawnSync("bun", [join(root, "scripts/releaseNotes.ts"), "v0.0.1", "v0.0.2", "--out-dir", out], { cwd: dir, encoding: "utf8" });
    expect(r.status).toBe(0);
    writeFileSync(join(dir, ".installed-tag"), "v0.0.2\n");
    try {
      __setReleaseNotesDirForTests(out);
      __setInstalledTagPathForTests(join(dir, ".installed-tag"));
      expect(installedTag()).toBe("v0.0.2");
      expect(releaseNoteFor(installedTag())).toContain("draft");
      expect(releasesWithoutNote(["v0.0.2"])).toEqual([]);
    } finally {
      __setInstalledTagPathForTests(null);
      __setReleaseNotesDirForTests(null);
    }
  });
});
