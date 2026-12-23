import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PersonRow } from "@/types";
import { canReadNotes, type NotesActor } from "./access";
import { readNote } from "./store";
import { noteBodyOf, saveNoteFromEditor, type NoteEditorSave } from "./tools";
import { ensureVault, type VaultRef } from "./vault";

// The note's history is the vault's git log for that one file (HOME-08): every write is one commit, so a version is a commit
// and a restore is a new save of an old version, never a rewind. Git is only ever run with an argument array, a validated hex
// commit id and `--` before the path, so no user text can reach git as an option.
export const HISTORY_MAX = 50;
const COMMIT_ID = /^[0-9a-f]{7,40}$/i;
const FRONT_MATTER = /^---\s*\n([\s\S]*?)\n---\s*\n?/;
export const BAD_COMMIT_TEXT = "That version id is not valid. Pick a version from the history list.";
const NO_VERSION_TEXT = "That version is not in this note's history. Reload the history list and pick again.";
const NOT_FOUND_TEXT = "Note not found.";

export interface HistoryEntry { commit: string; time: string; message: string }
export interface HistoryVersion { commit: string; time: string; title: string; body: string }
export type HistoryResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 409 | 500; error: string };

export const isCommitId = (value: string): boolean => COMMIT_ID.test(value);

function git(dir: string, args: string[]): { ok: boolean; out: string } {
  const proc = Bun.spawnSync(["git", "--no-pager", ...args], { cwd: dir, stdout: "pipe", stderr: "ignore" });
  return { ok: proc.exitCode === 0, out: new TextDecoder().decode(proc.stdout) };
}
function locate(actor: NotesActor, id: string): { dir: string; path: string; vault: VaultRef } | null {
  const note = readNote(actor, id);
  if (!note) return null;
  const vault: VaultRef = note.scope === "household" ? { scope: "household" } : { scope: "person", ownerPersonId: actor.companionOf || actor.id };
  return { dir: ensureVault(undefined, vault), path: note.path, vault };
}
function titleOf(content: string, fallback: string): string {
  const match = content.match(FRONT_MATTER);
  const line = match?.[1]?.split("\n").find((l) => /^title:/.test(l));
  if (!line) return fallback;
  const raw = line.replace(/^title:\s*/, "").trim();
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length > 1) { try { return String(JSON.parse(raw)); } catch { /* fall through */ } }
  return raw.replace(/^['"]|['"]$/g, "") || fallback;
}

/** The note's own commits, newest first, at most 50: a short id, the commit time and the one-line message (never file content). */
export function noteHistory(actor: NotesActor, id: string): HistoryResult<HistoryEntry[]> {
  if (!canReadNotes(actor)) return { ok: false, status: 403, error: "Notes are not available for this person." };
  const where = locate(actor, id);
  if (!where) return { ok: false, status: 404, error: NOT_FOUND_TEXT };
  if (!existsSync(join(where.dir, ".git"))) return { ok: true, value: [] };
  const log = git(where.dir, ["log", "-n", String(HISTORY_MAX), "--format=%H%x1f%cI%x1f%s", "--", where.path]);
  if (!log.ok) return { ok: true, value: [] };
  const value = log.out.split("\n").filter(Boolean).map((line) => { const [hash = "", time = "", ...rest] = line.split("\x1f"); return { commit: hash.slice(0, 10), time, message: rest.join(" ").split(/[\r\n]/)[0]! }; });
  return { ok: true, value };
}

function versionOf(where: { dir: string; path: string }, commit: string): { full: string; time: string; content: string } | null {
  const full = git(where.dir, ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
  const hash = full.out.trim();
  if (!full.ok || !COMMIT_ID.test(hash)) return null;
  // Only a commit that touched this file counts, so a version id from another note can never read this note's path.
  const touched = git(where.dir, ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", hash, "--", where.path]);
  if (!touched.ok || !touched.out.trim()) return null;
  const when = git(where.dir, ["log", "-n", "1", "--format=%cI", hash]);
  const shown = git(where.dir, ["show", `${hash}:${where.path}`]);
  if (!shown.ok) return null;
  return { full: hash, time: when.out.trim(), content: shown.out };
}

/** One old version of the note, read only. */
export function noteVersion(actor: NotesActor, id: string, commit: string): HistoryResult<HistoryVersion> {
  if (!canReadNotes(actor)) return { ok: false, status: 403, error: "Notes are not available for this person." };
  if (!isCommitId(commit)) return { ok: false, status: 400, error: BAD_COMMIT_TEXT };
  const where = locate(actor, id);
  if (!where) return { ok: false, status: 404, error: NOT_FOUND_TEXT };
  const version = versionOf(where, commit);
  if (!version) return { ok: false, status: 404, error: NO_VERSION_TEXT };
  return { ok: true, value: { commit: version.full.slice(0, 10), time: version.time, title: titleOf(version.content, readNote(actor, id)?.title ?? ""), body: noteBodyOf(version.content) } };
}

/** Saves an old version as a NEW save through the editor's save path: one commit, one audit row, one undo receipt, hash checked. */
export function restoreNoteVersion(person: PersonRow, id: string, commit: string, expectedHash: string): NoteEditorSave {
  const actor: NotesActor = { id: person.id, role: person.role };
  const old = noteVersion(actor, id, commit);
  if (!old.ok) return old as NoteEditorSave;
  return saveNoteFromEditor(person, { ref: id, title: old.value.title, body: old.value.body, expectedHash });
}
