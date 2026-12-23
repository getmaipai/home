import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { notes } from "@/db/schema";
import type { ToolSpec } from "@/lib/llm";
import type { PersonRow } from "@/types";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { canReadNotes, actingRole, type NotesActor } from "./access";
import { buildChecklist } from "./captureParse";
import { indexVault } from "./index";
import { listNotes, readNote } from "./store";
import { searchNotes } from "./search";
import { embed } from "@/lib/llm";
import { ensureVault, ensureVaultRepo, isVaultReadOnly, READ_ONLY_MESSAGE, vaultPath, type VaultRef } from "./vault";
import { recordToolAudit } from "@/lib/toolAudit";
import { recordUndo, type UndoInverse } from "@/lib/toolUndo";

export const NOTES_TOOL_IDS = ["notes_search", "notes_read", "notes_list", "notes_create", "notes_append", "notes_capture"] as const;
export const NOTES_TOOL_ID = "notes";
const actionArgs: Record<string, Record<string, unknown>> = {
  notes_search: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 30 } }, notes_read: { ref: { type: "string" } }, notes_list: {},
  notes_create: { title: { type: "string" }, body: { type: "string" }, vault: { type: "string", enum: ["person", "household"] }, child_disclosure: { type: "string", enum: ["adult_only", "teen_ok", "child_ok"] } },
  notes_append: { ref: { type: "string" }, text: { type: "string" }, expected_hash: { type: "string" } }, notes_capture: { items: { type: "array", items: { type: "string" } }, topic: { type: "string" }, kind: { type: "string", enum: ["journal", "gratitude", "maintenance_log"] }, entry: { type: "string" }, text: { type: "string" }, vault: { type: "string", enum: ["person", "household"] } },
};
export function notesToolsFor(actor: NotesActor): ToolSpec[] {
  if (!canReadNotes(actor)) return [];
  return NOTES_TOOL_IDS.map((id) => ({ id, description: id === "notes_search" ? "Search your own and visible household notes." : id === "notes_append" ? "Use notes append for notes the person explicitly asks to keep or retrieve. Pass expected_hash as the hash line notes_read returned for the note, so a changed note conflicts instead of being overwritten." : `Use ${id.replaceAll("_", " ")} for notes the person explicitly asks to keep or retrieve.`, args: { type: "object", required: Object.keys(actionArgs[id]!).filter((key) => !["limit", "vault", "child_disclosure"].includes(key)), properties: actionArgs[id], additionalProperties: false } }));
}
function actorRef(actor: PersonRow): NotesActor { const companionOf = (actor as PersonRow & { companionOf?: string | null }).companionOf; return { id: actor.id, role: actor.role, ...(companionOf ? { companionOf } : {}) }; }
function vaultFor(actor: PersonRow, scope: "person" | "household"): VaultRef { return scope === "household" ? { scope } : { scope, ownerPersonId: (actor as PersonRow & { companionOf?: string | null }).companionOf || actor.id }; }
export function commit(dir: string, title: string): void {
  ensureVaultRepo(dir);
  const run = (args: string[]) => { const p = Bun.spawnSync(["git", ...args], { cwd: dir, stdout: "ignore", stderr: "pipe" }); if (p.exitCode !== 0) throw new Error(new TextDecoder().decode(p.stderr).trim() || "note commit failed"); };
  run(["add", "-A"]); run(["-c", "user.name=MaiPai Home", "-c", "user.email=home@localhost", "commit", "--allow-empty", "-m", `note: ${title}`, "--author", "MaiPai Home <home@localhost>"]);
}
/** The three disclosure values the notes index accepts. Anything else becomes adult_only so a crafted value can never
 * carry newlines into the front matter and forge extra fields. */
const DISCLOSURE_VALUES = ["adult_only", "teen_ok", "child_ok"] as const;
export function disclosureOf(value: unknown): (typeof DISCLOSURE_VALUES)[number] {
  const single = String(value ?? "").split(/[\r\n]+/)[0]!.trim();
  return (DISCLOSURE_VALUES as readonly string[]).includes(single) ? single as (typeof DISCLOSURE_VALUES)[number] : "adult_only";
}
export function frontMatter(title: string, body: string, id = randomUUID(), disclosure: unknown = "adult_only"): string { return `---\nid: ${id}\ntitle: ${title.replace(/[\r\n]/g, " ")}\nchild_disclosure: ${disclosureOf(disclosure)}\n---\n${body.trim()}\n`; }
function noteByRef(actor: NotesActor, ref: string) { return readNote(actor, ref); }
function writeNote(input: { actor: PersonRow; vault: VaultRef; title: string; body: string; name: string; turnId?: string; previous?: string; label?: string }): string {
  if (isVaultReadOnly(undefined, input.vault)) throw new Error(READ_ONLY_MESSAGE);
  const dir = ensureVault(undefined, input.vault); const rel = `${input.name}.md`; const path = vaultPath(undefined, input.vault, rel);
  mkdirSync(dir, { recursive: true }); if (existsSync(path) && input.previous === undefined) throw new Error("A note with that name already exists.");
  const existed = existsSync(path); const oldContent = existed ? readFileSync(path, "utf8") : null;
  writeFileSync(path, input.body, "utf8");
  try { indexVault(input.vault); commit(dir, input.title); }
  catch (error) { if (oldContent === null) { try { unlinkSync(path); } catch {} } else writeFileSync(path, oldContent, "utf8"); try { Bun.spawnSync(["git", "reset", "-q", "--", rel], { cwd: dir }); } catch {} try { indexVault(input.vault); } catch {} throw error; }
  const row = db.select().from(notes).where(and(eq(notes.vaultScope, input.vault.scope), eq(notes.path, rel))).get();
  if (input.previous === undefined) {
    const inverse: UndoInverse = { kind: "note_create", scope: input.vault.scope, ownerPersonId: input.vault.ownerPersonId ?? null, path: rel, title: input.title, noteId: row?.id ?? "", contentHash: row?.contentHash ?? "" };
    recordUndo({ personId: input.actor.id, turnId: input.turnId, tool: NOTES_TOOL_ID, action: input.label ?? (input.name.startsWith("inbox/") ? "capture" : "create"), inverse });
  } else recordUndo({ personId: input.actor.id, turnId: input.turnId, tool: NOTES_TOOL_ID, action: input.label ?? "append", inverse: { kind: "note_append", scope: input.vault.scope, ownerPersonId: input.vault.ownerPersonId ?? null, path: rel, title: input.title, previous: input.previous, currentHash: createHash("sha256").update(input.body).digest("hex") } });
  recordToolAudit({ personId: input.actor.id, tool: NOTES_TOOL_ID, action: input.label ?? (input.name.startsWith("inbox/") ? "capture" : input.previous === undefined ? "create" : "append"), decision: "do", band: actingRole(actorRef(input.actor)) });
  return row?.id ?? rel;
}
export type NotesQueryVector = { vector: Float32Array; model: string };
/** Embeds the search text once. Any failure (engine down, not ok, odd shape) gives undefined so the search stays lexical. */
export async function embedNotesQuery(query: string): Promise<NotesQueryVector | undefined> {
  try {
    const result = await embed([query]);
    if (!result.ok) return undefined;
    const first = result.value.vectors[0];
    return first?.length ? { vector: new Float32Array(first), model: result.value.model } : undefined;
  } catch { return undefined; }
}
const RUNNING_NOTES: Record<string, { title: string; name: string }> = { journal: { title: "Journal", name: "journal" }, gratitude: { title: "Gratitude", name: "gratitude" }, maintenance_log: { title: "Maintenance log", name: "maintenance-log" } };
/** The structured capture: a dated checklist from items, or one dated line in a running note. Takes arguments only; never calls the model. */
function captureStructured(input: { args: Record<string, unknown>; turnId?: string }, actor: PersonRow, vault: VaultRef): string {
  const date = new Date().toISOString().slice(0, 10);
  const kindArg = input.args.kind === undefined ? "" : String(input.args.kind);
  if (kindArg) {
    const running = RUNNING_NOTES[kindArg];
    if (!running) return "Nothing saved: kind must be journal, gratitude or maintenance_log. Try again with one of those.";
    const line = String(input.args.entry ?? "").replace(/\r?\n+/g, " ").trim();
    if (!line) return "Nothing to save: the entry was empty. Pass one sentence to add.";
    const rel = `${running.name}.md`; const path = vaultPath(undefined, vault, rel); const section = `## ${date}\n\n${line}\n`;
    if (!existsSync(path)) { writeNote({ actor, vault, title: running.title, body: frontMatter(running.title, section), name: running.name, turnId: input.turnId, label: "capture" }); return `Started ${running.title} with today's entry.`; }
    const previous = readFileSync(path, "utf8");
    writeNote({ actor, vault, title: running.title, body: `${previous}${previous.endsWith("\n") ? "" : "\n"}\n${section}`, name: running.name, turnId: input.turnId, previous, label: "capture" });
    return `Added today's entry to ${running.title}.`;
  }
  const items = Array.isArray(input.args.items) ? input.args.items.map((i) => String(i).replace(/\r?\n+/g, " ").trim()).filter(Boolean) : [];
  if (!items.length) return "Nothing to save: no items were given. Pass at least one item for the checklist.";
  const topic = String(input.args.topic ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 60);
  const title = `Checklist ${date}${topic ? ` ${topic}` : ""}`; const body = items.map((i) => `- [ ] ${i}`).join("\n");
  const id = randomUUID(); const name = `inbox/${date}-${id.slice(0, 8)}`;
  mkdirSync(vaultPath(undefined, vault, "inbox/x.md").replace(/\/x\.md$/, ""), { recursive: true });
  writeNote({ actor, vault, title, body: frontMatter(title, body, id), name, turnId: input.turnId, label: "capture" });
  return `Saved ${title}.\n${body}`;
}
export async function runNotesTool(input: { actor: PersonRow; companionOf?: string | null; tool?: string; args: Record<string, unknown>; callId: string; turnId?: string; surface?: string; embedQuery?: (query: string) => Promise<NotesQueryVector | undefined> }): Promise<ToolExecutionOutcome> {
  const start = Date.now(); const actor = { ...actorRef(input.actor), ...(input.companionOf ? { companionOf: input.companionOf } : {}) }; const action = String(input.tool?.replace(/^notes_/, "") ?? input.args.action ?? "");
  const fail = (text: string) => outcomeOf({ callId: input.callId, packageId: NOTES_TOOL_ID, status: "succeeded", via: "tool_call", args: {}, result: { reply: { text }, actions: [] }, durationMs: Date.now() - start });
  if (!canReadNotes(actor)) return fail(action === "create" && input.args.vault === "household" ? "Household note write refused: notes are not available for this person." : "Notes are not available for this person.");
  if (action === "search") {
    const query = String(input.args.query ?? ""); const limit = Math.max(1, Math.min(30, Number(input.args.limit) || 10));
    let queryVector: NotesQueryVector | undefined; try { queryVector = query.trim() ? await (input.embedQuery ?? embedNotesQuery)(query) : undefined; } catch { queryVector = undefined; }
    const rows = searchNotes(actor, query, { ...(queryVector ? { queryVector } : {}), limit }); return fail(rows.length ? rows.map((n) => `${n.title}${n.heading ? `, ${n.heading}` : ""}: ${n.snippet}`).join("\n") : "No matching notes."); }
  if (action === "list") { const rows = listNotes(actor); return fail(rows.length ? rows.map((n) => `${n.title} [${n.scope}] (${n.id})`).join("\n") : "No notes."); }
  if (action === "read") { const n = noteByRef(actor, String(input.args.ref ?? "")); return fail(n ? `${n.title}\nhash: ${createHash("sha256").update(n.content).digest("hex")}\n${n.content}` : "Note not found."); }
  if (action !== "create" && action !== "append" && action !== "capture") return fail("Unknown notes action.");
  if (input.companionOf && action !== "capture") return fail("A companion can capture a new note for its person; direct edits need a proposal path that is outside this slice.");
  const scope = input.args.vault === "household" ? "household" : "person";
  if (scope === "household" && !["admin", "owner"].includes(actingRole(actor))) return fail("Household note write refused: only an admin can write directly. Adult proposals need the notes proposal table, which is not part of this slice.");
  const actingActor = input.companionOf ? ({ ...input.actor, companionOf: input.companionOf } as PersonRow) : input.actor;
  const vault = vaultFor(actingActor, scope);
  try {
    if (action !== "append" && isVaultReadOnly(undefined, vault)) return fail(READ_ONLY_MESSAGE);
    if (action === "capture" && !String(input.args.text ?? "").trim()) return fail(captureStructured(input, actingActor, vault));
    if (action === "append") {
      const existing = noteByRef(actor, String(input.args.ref ?? "")); if (!existing) return fail("Note not found.");
      if (existing.scope === "household" && !["admin", "owner"].includes(actingRole(actor))) return fail("Household note write refused: only an admin can write directly. Adult proposals need the notes proposal table, which is not part of this slice.");
      if (isVaultReadOnly(undefined, vaultFor(actingActor, existing.scope))) return fail(READ_ONLY_MESSAGE);
      const path = vaultPath(undefined, vaultFor(actingActor, existing.scope), existing.path); const previous = readFileSync(path, "utf8"); const hash = createHash("sha256").update(previous).digest("hex");
      if (hash !== input.args.expected_hash) return fail("Conflict: the note changed since it was read. Nothing was overwritten.");
      const separator = previous.endsWith("\n") ? "" : "\n"; const next = `${previous}${separator}\n## Appended ${new Date().toISOString().slice(0, 10)}\n\n${String(input.args.text ?? "").trim()}\n`;
      const id = writeNote({ actor: actingActor, vault: vaultFor(actingActor, existing.scope), title: existing.title, body: next, name: existing.path.replace(/\.md$/, ""), turnId: input.turnId, previous }); return fail(`Appended to ${existing.title} (${id}).`);
    }
    let title = String(input.args.title ?? "").trim(); let body = String(input.args.body ?? ""); let name = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (action === "capture") { const checklist = buildChecklist([String(input.args.text ?? "")], new Date()); title = checklist.title; body = checklist.body; name = `inbox/${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`; }
    if (!title || !body.trim()) return fail("A note title and body are required.");
    const noteId = randomUUID(); if (!name) name = `note-${noteId.slice(0, 8)}`;
    const path = vaultPath(undefined, vault, `${name}.md`); mkdirSync(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    const content = frontMatter(title, body, noteId, input.args.child_disclosure); const id = writeNote({ actor: actingActor, vault, title, body: content, name, turnId: input.turnId }); return fail(`Saved ${title} (${id}).\n${body}`);
  } catch (error) { return fail(`Could not save note: ${error instanceof Error ? error.message : "write failed"}`); }
}
