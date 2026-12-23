import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const wrapper = join(import.meta.dir, "ship-notes.sh");
const notesTs = join(import.meta.dir, "releaseNotes.ts");

describe("ship-notes.sh", () => {
  test("a broken notes command prints a warning and still exits 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "ship-notes-"));
    const broken = join(dir, "broken.sh");
    writeFileSync(broken, "#!/usr/bin/env bash\necho boom >&2\nexit 7\n");
    chmodSync(broken, 0o755);
    const r = spawnSync("bash", [wrapper, "v0.2.98", "v0.2.99", join(dir, "out")], { encoding: "utf8", env: { ...process.env, MAIPAI_SHIP_NOTES_CMD: broken } });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("ship notes: warning");
  });
  test("a missing notes command also exits 0 with a warning", () => {
    const r = spawnSync("bash", [wrapper, "v0.2.98", "v0.2.99", "/nonexistent-out"], { encoding: "utf8", env: { ...process.env, MAIPAI_SHIP_NOTES_CMD: "/nonexistent/cmd" } });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("ship notes: warning");
  });
  test("with fake git history the note has no hashes, ticket IDs or feat( prefixes", () => {
    const dir = mkdtempSync(join(tmpdir(), "ship-notes-git-"));
    const g = (...a: string[]) => spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
    g("init", "-q");
    g("commit", "--allow-empty", "-q", "-m", "start");
    g("tag", "v0.0.1");
    g("commit", "--allow-empty", "-q", "-m", "feat(chat): CHAT-21 chips hide the repeated question (verify: code)");
    g("commit", "--allow-empty", "-q", "-m", "fix(updates): UPD-04 the Updates page no longer shows a blank row after a restart abc1234");
    g("tag", "v0.0.2");
    const stub = join(dir, "stub.sh");
    writeFileSync(stub, `#!/usr/bin/env bash\ncd ${JSON.stringify(dir)} && exec bun ${JSON.stringify(notesTs)} "$@"\n`);
    chmodSync(stub, 0o755);
    const out = join(dir, "out");
    const r = spawnSync("bash", [wrapper, "v0.0.1", "v0.0.2", out], { encoding: "utf8", env: { ...process.env, MAIPAI_SHIP_NOTES_CMD: stub } });
    expect(r.status).toBe(0);
    const file = join(out, "v0.0.2.md");
    expect(existsSync(file)).toBe(true);
    const note = readFileSync(file, "utf8");
    expect(note).toContain("Chips hide the repeated question.");
    expect(note).not.toMatch(/\b[0-9a-f]{7,40}\b/);
    expect(note).not.toMatch(/\b[A-Z][A-Z0-9]+-\d+\b/);
    expect(note).not.toMatch(/feat\(|fix\(/);
  });
});
