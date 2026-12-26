import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { resolveBrowseTarget, projectsRootFor } from "@/lib/codingImportRoots";
import { recordToolAudit } from "@/lib/toolAudit";
import { recordUndo, type UndoInverse } from "@/lib/toolUndo";
import { actingRole, canReadNotes, type NotesActor } from "./access";
import { indexVault, parseNote } from "./index";
import { commit, disclosureOf, frontMatter, NOTES_TOOL_ID } from "./tools";
import { ensureVault, isVaultReadOnly, vaultPath, type VaultRef } from "./vault";
import { makeDir } from "@/lib/classFolders";

// HOME-08 slice 8: the folder importer. It copies markdown from a folder inside the person's own projects folder (the same safe root the code
// importer browses: no "..", no link in any part of the path) into their vault, or into the household vault for an admin. One commit, one audit
// row and one undo receipt cover the whole run. Nothing here logs a file name or any file content.
export const IMPORT_MAX_FILES = 2000;
export const IMPORT_MAX_BYTES = 1024 * 1024;
const MAX_DEPTH = 20;
const MAX_SKIPPED_LISTED = 500;

export interface ImportSkip { path: string; reason: string }
export interface ImportCollision { from: string; to: string }
export type ImportResult =
  | { ok: true; imported: number; skipped: ImportSkip[]; skippedTotal: number; collisions: ImportCollision[]; undoId: string | null }
  | { ok: false; status: 400 | 403 | 404 | 500; error: string };
const refuse = (status: 400 | 403 | 404 | 500, error: string): ImportResult => ({ ok: false, status, error });

/** The path the person typed as a path relative to their projects folder. An absolute path is accepted only when it lies inside that folder. */
function relativeToProjects(personId: string, requested: string): string {
  if (!requested.startsWith("/")) return requested;
  let rootReal: string; let target: string;
  try { rootReal = realpathSync(projectsRootFor(personId)); target = realpathSync(requested); } catch { return requested; }
  return target === rootReal ? "" : target.startsWith(rootReal + sep) ? target.slice(rootReal.length + 1) : requested;
}

interface Candidate { rel: string; abs: string }
function walk(base: string, dir: string, depth: number, found: Candidate[], skipped: ImportSkip[]): void {
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const abs = join(dir, entry.name); const rel = abs.slice(base.length + 1);
    if (entry.isSymbolicLink()) { skipped.push({ path: rel, reason: "a link, which is never followed" }); continue; }
    if (entry.isDirectory()) { if (depth < MAX_DEPTH) walk(base, abs, depth + 1, found, skipped); else skipped.push({ path: rel, reason: "folders nest too deep" }); continue; }
    if (!entry.isFile()) continue;
    if (!entry.name.toLowerCase().endsWith(".md")) { skipped.push({ path: rel, reason: "not a markdown file" }); continue; }
    found.push({ rel, abs });
  }
}
/** Opens without following a link, so a file swapped for a link after the walk is never read. */
function readTextFile(abs: string): { text: string } | { skip: string } {
  let fd: number;
  try { fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return { skip: "could not be opened (a link or unreadable)" }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { skip: "not a regular file" };
    if (st.size > IMPORT_MAX_BYTES) return { skip: "over 1 MB" };
    const text = readFileSync(fd, "utf8");
    return text.includes("\0") ? { skip: "not text" } : { text };
  } finally { closeSync(fd); }
}

export function importNotesFolder(actor: NotesActor, input: { sourceDir: string; scope: "person" | "household" }): ImportResult {
  const role = actingRole(actor);
  if (!canReadNotes(actor) || !["adult", "admin", "owner"].includes(role)) return refuse(403, "Importing notes is for adults. Ask an adult or an admin to import this folder, or add the notes one at a time.");
  if (input.scope === "household" && !["admin", "owner"].includes(role)) return refuse(403, "Only an admin can import into the household notes. Ask an admin, or import into your own notes instead.");
  if (typeof input.sourceDir !== "string") return refuse(400, "Send the folder as a path inside your projects folder, such as \"my-notes\".");
  const target = resolveBrowseTarget(actor.id, relativeToProjects(actor.id, input.sourceDir));
  if (!target.ok) return refuse(target.status, target.error);
  const vault: VaultRef = input.scope === "household" ? { scope: "household" } : { scope: "person", ownerPersonId: actor.companionOf || actor.id };
  const dir = ensureVault(undefined, vault);
  if (isVaultReadOnly(undefined, vault)) return refuse(403, "This notes vault is read-only, so nothing was imported. Import into a vault you can edit instead.");

  const found: Candidate[] = []; const skipped: ImportSkip[] = [];
  walk(target.dir, target.dir, 0, found, skipped);
  const written: Array<{ rel: string; hash: string }> = []; const collisions: ImportCollision[] = [];
  const pending = new Set<string>();
  const cleanup = () => { for (const file of written) { try { unlinkSync(vaultPath(undefined, vault, file.rel)); } catch {} } try { indexVault(vault); } catch {} };
  try {
    for (const file of found) {
      if (written.length >= IMPORT_MAX_FILES) { skipped.push({ path: file.rel, reason: `over the ${IMPORT_MAX_FILES} file limit for one import` }); continue; }
      const read = readTextFile(file.abs);
      if ("skip" in read) { skipped.push({ path: file.rel, reason: read.skip }); continue; }
      let name = file.rel.replace(/\.md$/i, "");
      try { vaultPath(undefined, vault, `${name}.md`); } catch { skipped.push({ path: file.rel, reason: "the name cannot be used in a vault" }); continue; }
      let finalName = name; let n = 2;
      while (existsSync(vaultPath(undefined, vault, `${finalName}.md`)) || pending.has(finalName.toLowerCase())) finalName = `${name}-${n++}`;
      pending.add(finalName.toLowerCase());
      // Front matter keeps only what the notes tools write: a fresh id, the title and the disclosure value. Every other key is dropped.
      const parsed = parseNote(read.text);
      const title = (parsed.title || basename(name)).slice(0, 200);
      const content = frontMatter(title, parsed.body, randomUUID(), disclosureOf(parsed.child_disclosure));
      const out = vaultPath(undefined, vault, `${finalName}.md`);
      makeDir(dirname(out), { recursive: true }); writeFileSync(out, content, "utf8");
      written.push({ rel: `${finalName}.md`, hash: createHash("sha256").update(content).digest("hex") });
      if (finalName !== name) collisions.push({ from: file.rel, to: `${finalName}.md` });
    }
    if (written.length) { indexVault(vault); commit(dir, `import ${written.length} notes`); }
  } catch (error) {
    cleanup();
    return refuse(500, `The import stopped and nothing was kept (${error instanceof Error ? error.message : "write failed"}). Check the folder and try again.`);
  }
  let undoId: string | null = null;
  if (written.length) {
    const inverses: UndoInverse[] = written.map((file) => ({ kind: "note_create", scope: vault.scope, ownerPersonId: vault.ownerPersonId ?? null, path: file.rel, title: `import ${file.rel}`, noteId: "", contentHash: file.hash }));
    undoId = recordUndo({ personId: actor.id, tool: NOTES_TOOL_ID, action: "import", inverse: inverses.length === 1 ? inverses[0]! : { kind: "batch", inverses } }).id;
    recordToolAudit({ personId: actor.id, tool: NOTES_TOOL_ID, action: "import", decision: "do", band: role, count: written.length });
  }
  return { ok: true, imported: written.length, skipped: skipped.slice(0, MAX_SKIPPED_LISTED), skippedTotal: skipped.length, collisions, undoId };
}
