import { existsSync, lstatSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { makeDir } from "@/lib/classFolders";

export type VaultScope = "person" | "household";
export interface VaultRef { scope: VaultScope; ownerPersonId?: string | null }
let testRoot: string | null = null;
export function setNotesDataRootForTests(root: string | null): void { testRoot = root; (globalThis as { __notesTestRoot?: string }).__notesTestRoot = root ?? undefined; }
function dataRoot(root?: string): string { const value = root ?? testRoot ?? join(import.meta.dir, "../../../data"); return resolve(value); }
export function vaultPath(root: string | undefined, vault: VaultRef, path = ""): string {
  const base = root ? resolve(root) : dataRoot();
  const vaultRoot = vault.scope === "household" ? join(base, "data", "notes", "household") : join(base, "data", "notes", "people", safePersonId(vault.ownerPersonId));
  if (path && (isAbsolute(path) || path.includes("\\") || path.split("/").some((part) => part === ".." || part === "." || part.startsWith(".") || !part))) throw new Error("Invalid note path");
  if (path && !path.toLowerCase().endsWith(".md")) throw new Error("Notes must be markdown files");
  const target = resolve(vaultRoot, path);
  if (target !== vaultRoot && !target.startsWith(vaultRoot + sep)) throw new Error("Note path escapes its vault");
  // Resolve existing path segments with lstat so symlinks cannot redirect reads outside this vault.
  let cursor = vaultRoot;
  const parts = relative(vaultRoot, target).split(sep).filter(Boolean);
  for (const part of parts) {
    cursor = join(cursor, part);
    try { if (lstatSync(cursor).isSymbolicLink()) throw new Error("Symlinks are not allowed in note vault paths"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return target;
}
export function resolveVaultPath(root: string, vault: VaultRef, path: string): string { return vaultPath(root, vault, path); }
export function vaultRoot(root: string | undefined, vault: VaultRef): string { return vaultPath(root, vault); }
function safePersonId(id: string | null | undefined): string { if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid person id"); return id; }
export function ensureVault(root: string | undefined, vault: VaultRef): string { const dir = vaultRoot(root, vault); makeDir(dir, { recursive: true }); return dir; }
export function ensureVaultRepo(dir: string): void {
  if (existsSync(join(dir, ".git"))) return;
  const run = (args: string[]) => {
    const proc = Bun.spawnSync(["git", ...args], { cwd: dir, stdout: "ignore", stderr: "pipe" });
    if (proc.exitCode !== 0) throw new Error(`Could not initialize note vault repository: ${new TextDecoder().decode(proc.stderr).trim()}`);
  };
  run(["init"]);
  run(["config", "user.name", "MaiPai Notes"]);
  run(["config", "user.email", "notes@localhost"]);
  run(["config", "commit.gpgsign", "false"]);
}
/** A vault is a read-only source when its folder holds this marker (set by an admin; dot files are never indexed as notes). */
export const READ_ONLY_MARKER = ".maipai-readonly";
export const READ_ONLY_MESSAGE = "Nothing was saved: this notes folder is a read-only source. Save the note in your own notes instead, or ask an admin to make the folder writable.";
function markerState(marker: string): "none" | "file" | "link" {
  try { return lstatSync(marker).isSymbolicLink() ? "link" : "file"; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none"; return "link"; }
}
/** lstat, not exists: a dangling symlink named like the marker counts as read-only, the safe answer. */
export function isVaultReadOnly(root: string | undefined, vault: VaultRef): boolean { return markerState(join(vaultRoot(root, vault), READ_ONLY_MARKER)) !== "none"; }
export function setVaultReadOnly(root: string | undefined, vault: VaultRef, readOnly: boolean): void {
  const marker = join(ensureVault(root, vault), READ_ONLY_MARKER);
  const state = markerState(marker);
  if (state === "link") throw new Error("The read-only marker is a symbolic link, so it was left alone. Remove the link from the notes folder and try again.");
  if (readOnly) writeFileSync(marker, "This folder is a read-only source for MaiPai Notes.\n", "utf8");
  else if (state === "file") unlinkSync(marker);
}
