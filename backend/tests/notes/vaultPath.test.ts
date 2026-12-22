import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { indexVault } from "@/lib/notes/index";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveVaultPath } from "@/lib/notes/vault";

describe("notes vault paths", () => {
  test("resolves only paths inside a vault and refuses traversal and symlink escape", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-vault-"));
    try {
      const outside = join(root, "outside");
      mkdirSync(outside);
      writeFileSync(join(outside, "secret.md"), "secret");
      const vault = join(root, "data", "notes", "people", "p1");
      const path = resolveVaultPath(root, { scope: "person", ownerPersonId: "p1" }, "folder/note.md");
      expect(path).toBe(join(vault, "folder", "note.md"));
      expect(() => resolveVaultPath(root, { scope: "person", ownerPersonId: "p1" }, "../outside/secret.md")).toThrow();
      mkdirSync(vault, { recursive: true });
      symlinkSync(outside, join(vault, "escape"));
      expect(() => resolveVaultPath(root, { scope: "person", ownerPersonId: "p1" }, "escape/secret.md")).toThrow();
      symlinkSync(join(outside, "missing"), join(vault, "dangling.md"));
      expect(() => resolveVaultPath(root, { scope: "person", ownerPersonId: "p1" }, "dangling.md")).toThrow();
      mkdirSync(join(vault, ".git"), { recursive: true }); writeFileSync(join(vault, ".git", "config"), "secret");
      expect(() => resolveVaultPath(root, { scope: "person", ownerPersonId: "p1" }, ".git/config")).toThrow();
      expect(() => resolveVaultPath(root, { scope: "household" }, "/etc/passwd")).toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test("indexVault skips invalid file names instead of failing the vault", () => {
    const root = mkdtempSync(join(tmpdir(), "notes-invalid-name-"));
    try {
      const { setNotesDataRootForTests, vaultPath } = require("@/lib/notes/vault") as typeof import("@/lib/notes/vault");
      setNotesDataRootForTests(root); const dir = vaultPath(root, { scope: "household" }); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "bad\\name.md"), "broken");
      expect(() => indexVault({ scope: "household" })).not.toThrow();
      setNotesDataRootForTests(null);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
