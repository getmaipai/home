import { describe, test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INSTALL_SH } from "./installFixtures";

// STORAGE-DECLARED-03: the install grants the Stack's own user read-only access to the root-owned backup folders, so its Overview can size them.
function run(os: string, existingAcl: string) {
  const root = mkdtempSync(join(tmpdir(), "maipai-acl-"));
  for (const d of ["backups", "received-backups", "upgrade-backups"]) mkdirSync(join(root, d));
  const bin = join(root, "bin"); mkdirSync(bin);
  const log = join(root, "calls.log");
  for (const tool of ["chmod", "setfacl"]) { writeFileSync(join(bin, tool), `#!/bin/bash\necho "${tool} $*" >> "${log}"\n`); chmodSync(join(bin, tool), 0o755); }
  writeFileSync(join(bin, "ls"), `#!/bin/bash\necho "${existingAcl}"\n`); chmodSync(join(bin, "ls"), 0o755);
  const r = Bun.spawnSync(["bash", "-c", `source "${INSTALL_SH}"; PATH="${bin}:$PATH" grant_stack_read_backups "${root}" ${os} jessetorres`]);
  let calls = ""; try { calls = readFileSync(log, "utf8"); } catch {}
  return { code: r.exitCode, calls };
}

describe("grant_stack_read_backups", () => {
  test("macOS: a read-only inherited ACL for the Stack user on each backup folder, nothing wider", () => {
    const { code, calls } = run("macos", "");
    expect(code).toBe(0);
    const lines = calls.trim().split("\n");
    expect(lines).toHaveLength(3);
    for (const l of lines) {
      expect(l).toContain("+a jessetorres allow list,search,readattr,readextattr,readsecurity,read,file_inherit,directory_inherit");
      expect(l.replace(/^chmod -R /, "")).not.toMatch(/write|delete|append|chmod|chown/);
    }
  });
  test("macOS: idempotent, a folder that already has the entry is left alone", () => {
    expect(run("macos", " 0: user:jessetorres allow list,search,readattr,readextattr,readsecurity,file_inherit,directory_inherit").calls).toBe("");
  });
  test("Linux: read and traverse only, for now and for new files", () => {
    const { calls } = run("linux", "");
    expect(calls).toContain("setfacl -R -m u:jessetorres:rX");
    expect(calls).toContain("setfacl -R -d -m u:jessetorres:rX");
    expect(calls).not.toMatch(/rw|wx/);
  });
});
