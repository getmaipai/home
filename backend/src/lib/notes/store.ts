import { and, eq, or } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { noteChunks, notes } from "@/db/schema";
import { isChildBand, isTeenBand } from "@/lib/audience";
import { actingRole, visibleVaults, type NotesActor } from "./access";
import { indexVault } from "./index";
import { readFileSync } from "node:fs";
import { vaultPath, type VaultRef } from "./vault";

export interface NoteResult { id: string; note_key: string | null; title: string; heading: string; snippet: string; scope: "person" | "household"; path: string; content: string }
function visibleRows(actor: NotesActor) {
  const vaults = visibleVaults(actor); for (const vault of vaults) indexVault(vault);
  const clauses = vaults.map((v) => and(eq(notes.vaultScope, v.scope), v.scope === "person" ? eq(notes.ownerPersonId, v.ownerPersonId!) : undefined));
  if (!clauses.length) return [];
  return db.select().from(notes).where(or(...clauses)).all();
}
export function listNotes(actor: NotesActor): NoteResult[] {
  return visibleRows(actor).filter((n) => disclosed(actor, n.childDisclosure, n.vaultScope)).map((n) => {
    const chunk = db.select().from(noteChunks).where(eq(noteChunks.noteId, n.id)).all()[0];
    return { id: n.id, note_key: n.noteKey, title: n.title, heading: chunk?.heading ?? "", snippet: (chunk?.text ?? "").slice(0, 240), scope: n.vaultScope as "person" | "household", path: n.path, content: chunk?.text ?? "" };
  });
}
export function readNote(actor: NotesActor, idOrPath: string): NoteResult | null {
  const vaults = visibleVaults(actor);
  const matches = visibleRows(actor).filter((n) => n.id === idOrPath || n.noteKey === idOrPath || (n.path === idOrPath && vaults.filter((v) => v.scope === n.vaultScope && (v.scope === "household" || v.ownerPersonId === n.ownerPersonId)).length === 1));
  const row = matches.find((n) => n.vaultScope === "person" && n.ownerPersonId === (actor.companionOf || actor.id)) ?? matches.find((n) => n.vaultScope === "household");
  if (row && !disclosed(actor, row.childDisclosure, row.vaultScope)) return null;
  if (!row) return null;
  const vault: VaultRef = { scope: row.vaultScope as "person" | "household", ownerPersonId: row.ownerPersonId };
  const content = readFileSync(vaultPath(undefined, vault, row.path), "utf8");
  return { id: row.id, note_key: row.noteKey, title: row.title, heading: "", snippet: content.slice(0, 240), content, path: row.path, scope: row.vaultScope as "person" | "household" };
}
export function searchNotesLexical(actor: NotesActor, query: string): NoteResult[] {
  const terms = query.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!terms.length) return [];
  const match = terms.slice(0, 8).map((term) => `"${term.replace(/"/g, "")}"*`).join(" ");
  for (const vault of visibleVaults(actor)) indexVault(vault);
  let hits: Array<{note_id:string;chunk_id:string}> = [];
  try { hits = sqlite.query("SELECT note_id, chunk_id FROM note_chunks_fts WHERE note_chunks_fts MATCH ? ORDER BY rank").all(match) as typeof hits; } catch { return []; }
  const vaults = visibleVaults(actor); const seen = new Set<string>(); const rows = hits.flatMap(({note_id,chunk_id}) => { if (seen.has(note_id)) return []; const n = db.select().from(notes).where(eq(notes.id,note_id)).get(); const c = db.select().from(noteChunks).where(eq(noteChunks.id, chunk_id)).get(); if (!n || !c || !vaults.some((v) => v.scope === n.vaultScope && (v.scope === "household" || (v.ownerPersonId ?? null) === (n.ownerPersonId ?? null))) || !disclosed(actor, n.childDisclosure, n.vaultScope)) return []; seen.add(note_id); return [{id:n.id,note_key:n.noteKey,title:n.title,vault_scope:n.vaultScope,path:n.path,heading:c.heading,text:c.text,snippet:c.text.slice(0,180)}]; });
  return rows.slice(0, 100).map((r) => ({ id:r.id,note_key:r.note_key,title:r.title,heading:r.heading,snippet:r.snippet,scope:r.vault_scope as "person"|"household",path:r.path,content:r.text }));
}
function disclosed(actor: NotesActor, disclosure: string, scope: string): boolean {
  if (scope !== "household") return true;
  const role = actingRole(actor);
  const child = isChildBand(role), teen = isTeenBand(role);
  return (!child && !teen) || (child && disclosure === "child_ok") || (teen && ["child_ok", "teen_ok"].includes(disclosure));
}
