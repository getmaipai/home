import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, relative } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { noteChunks, noteLinks, notes } from "@/db/schema";
import { ensureVault, ensureVaultRepo, vaultPath, vaultRoot, type VaultRef } from "./vault";

interface Parsed { id?: string; title?: string; child_disclosure?: string; tags?: string[]; body: string }
function parse(raw: string): Parsed {
  const match = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  const fields: Record<string, string> = {};
  if (match) for (const line of match[1]!.split("\n")) {
    const field = line.match(/^([\w-]+):\s*(.*)$/);
    if (field) fields[field[1]!] = field[2]!.replace(/^['"]|['"]$/g, "");
  }
  return { id: fields.id || undefined, title: fields.title, child_disclosure: fields.child_disclosure, tags: [], body: match ? raw.slice(match[0].length) : raw };
}
function chunks(body: string): Array<{ heading: string; text: string }> {
  const result: Array<{ heading: string; text: string }> = [];
  let heading = "";
  let lines: string[] = [];
  const push = () => {
    const text = lines.join("\n").trim();
    if (text || heading) result.push({ heading, text });
    lines = [];
  };
  for (const line of body.split("\n")) {
    const found = line.match(/^#{1,6}\s+(.+)$/);
    if (found) { push(); heading = found[1]!.trim(); }
    else lines.push(line);
  }
  push();
  return result.length ? result : [{ heading: "", text: body.trim() }];
}
function markdownFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) found.push(...markdownFiles(path));
    else if (entry.isFile() && entry.name.endsWith(".md")) found.push(path);
  }
  return found.sort((a, b) => a.localeCompare(b));
}
function inVault(vault: VaultRef) {
  return and(eq(notes.vaultScope, vault.scope), vault.scope === "person" ? eq(notes.ownerPersonId, vault.ownerPersonId!) : isNull(notes.ownerPersonId));
}
function getByPath(vault: VaultRef, path: string) {
  return db.select().from(notes).where(and(inVault(vault), eq(notes.path, path))).get();
}
function getByKey(vault: VaultRef, key: string) {
  return db.select().from(notes).where(and(inVault(vault), eq(notes.noteKey, key))).get();
}
function getKeylessByHash(vault: VaultRef, hash: string, present: Set<string>) {
  return db.select().from(notes).where(and(inVault(vault), isNull(notes.noteKey), eq(notes.contentHash, hash))).all().find((row) => !present.has(row.path));
}
function removeIndex(noteId: string) {
  sqlite.query("DELETE FROM note_chunks_fts WHERE note_id = ?").run(noteId);
  db.delete(noteChunks).where(eq(noteChunks.noteId, noteId)).run();
  db.delete(noteLinks).where(eq(noteLinks.fromNoteId, noteId)).run();
}
function writeIndex(noteId: string, vault: VaultRef, path: string, parsed: Parsed, hash: string, mtime: number) {
  const title = parsed.title || basename(path, ".md");
  db.insert(notes).values({
    id: noteId, noteKey: parsed.id ?? null, vaultScope: vault.scope, ownerPersonId: vault.ownerPersonId ?? null,
    path, title, contentHash: hash, childDisclosure: parsed.child_disclosure || "adult_only", mtime, indexedAt: new Date().toISOString(),
  }).onConflictDoUpdate({
    target: notes.id,
    set: { noteKey: parsed.id ?? null, vaultScope: vault.scope, ownerPersonId: vault.ownerPersonId ?? null, path, title, contentHash: hash, childDisclosure: parsed.child_disclosure || "adult_only", mtime, indexedAt: new Date().toISOString() },
  }).run();
  chunks(parsed.body).forEach((chunk, ordinal) => {
    const chunkId = `${noteId}:${ordinal}`;
    db.insert(noteChunks).values({ id: chunkId, noteId, ordinal, heading: chunk.heading, text: chunk.text }).run();
    sqlite.query("INSERT INTO note_chunks_fts(chunk_id,note_id,title,heading,text) VALUES(?,?,?,?,?)").run(chunkId, noteId, title, chunk.heading, chunk.text);
  });
}
function indexFile(path: string, vault: VaultRef, claimed: Set<string>, present: Set<string>): string {
  const root = (globalThis as { __notesTestRoot?: string }).__notesTestRoot;
  const base = vaultRoot(root, vault);
  const safe = vaultPath(root, vault, relative(base, path));
  const raw = readFileSync(safe, "utf8");
  const parsed = parse(raw);
  const hash = createHash("sha256").update(raw).digest("hex");
  const pathKey = relative(base, safe);
  const st = statSync(safe);
  let key = parsed.id;
  if (key && claimed.has(key)) key = undefined;
  if (key) claimed.add(key);
  const current = key ? getByKey(vault, key) : getByPath(vault, pathKey);
  const renamed = !key && !current ? getKeylessByHash(vault, hash, present) : undefined;
  const row = current ?? renamed;
  const id = row?.id ?? randomUUID();
  if (row && row.contentHash !== hash) removeIndex(id);
  else if (row && row.path !== pathKey) {
    sqlite.query("DELETE FROM note_chunks_fts WHERE note_id = ?").run(id);
    db.delete(noteChunks).where(eq(noteChunks.noteId, id)).run();
  }
  if (!row || row.path !== pathKey || row.contentHash !== hash || row.noteKey !== (key ?? null)) {
    writeIndex(id, vault, pathKey, { ...parsed, id: key }, hash, Math.floor(st.mtimeMs));
  }
  present.add(pathKey);
  return id;
}
export function indexNote(path: string, vault?: VaultRef): string {
  if (!vault) throw new Error("indexNote requires a vault scope");
  ensureVaultRepo(vaultRoot((globalThis as { __notesTestRoot?: string }).__notesTestRoot, vault));
  return indexFile(path, vault, new Set(), new Set());
}
export function indexVault(vault: VaultRef): void {
  const root = (globalThis as { __notesTestRoot?: string }).__notesTestRoot;
  const dir = ensureVault(root, vault);
  const claimed = new Set<string>();
  const present = new Set<string>();
  for (const path of markdownFiles(dir)) {
    try { indexFile(path, vault, claimed, present); }
    catch (error) { console.warn(`[notes] skipped invalid file (${error instanceof Error ? error.message : "unknown error"})`); }
  }
  for (const row of db.select().from(notes).where(inVault(vault)).all()) {
    if (present.has(row.path)) continue;
    removeIndex(row.id);
    db.delete(notes).where(eq(notes.id, row.id)).run();
  }
}
export function rebuildIndex(vault: VaultRef): void { indexVault(vault); }
export function parseNote(raw: string): Parsed { return parse(raw); }
