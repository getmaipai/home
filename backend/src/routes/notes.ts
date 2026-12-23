import { createHash } from "node:crypto";
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, idParamSchema } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { canReadNotes, type NotesActor } from "@/lib/notes/access";
import { listNotes, readNote } from "@/lib/notes/store";
import { canWriteNote, createNoteFromEditor, noteBodyOf, NOTE_BODY_MAX, NOTE_TITLE_MAX, saveNoteFromEditor } from "@/lib/notes/tools";
import { searchNotes } from "@/lib/notes/search";
import { importNotesFolder } from "@/lib/notes/importer";
import { noteHistory, noteVersion, restoreNoteVersion } from "@/lib/notes/history";

export const notesRoutes = apiRouter();

// The actor the notes lib expects is just the signed-in person's id and
// role (the same shape the notes tools hand it), so every route builds it
// from c.get("person") with no extra lookup.
const notesActorOf = (person: { id: string; role: string }): NotesActor => ({ id: person.id, role: person.role });

const NoteSummarySchema = z.object({
  id: z.string().describe("The note's stable id"),
  title: z.string().describe("The note's title"),
  scope: z.enum(["person", "household"]).describe("Whose vault holds the note"),
  path: z.string().describe("The note's path inside its vault"),
  snippet: z.string().describe("A short excerpt of the note's first chunk"),
});

const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Notes"],
  summary: "List my visible notes",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ notes: z.array(NoteSummarySchema) }) } }, description: "Every note this person may see, without full content." },
    ...errorResponses({ 401: "Sign in first", 403: "Notes are not available for this person" }),
  },
});
notesRoutes.openapi(listRoute, (c) => {
  const actor = notesActorOf(c.get("person"));
  if (!canReadNotes(actor)) return c.json({ error: "Notes are not available for this person." }, 403);
  const notes = listNotes(actor).map(({ id, title, scope, path, snippet }) => ({ id, title, scope, path, snippet }));
  return c.json({ notes }, 200);
});

const searchQuerySchema = z.object({ q: z.string().default("") });

const searchRoute = createRoute({
  method: "get",
  path: "/search",
  tags: ["Notes"],
  summary: "Search my notes",
  middleware: [requireAuth] as const,
  request: { query: searchQuerySchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ notes: z.array(NoteSummarySchema) }) } }, description: "Notes matching the query, best first." },
    ...errorResponses({ 401: "Sign in first", 403: "Notes are not available for this person" }),
  },
});
notesRoutes.openapi(searchRoute, (c) => {
  const actor = notesActorOf(c.get("person"));
  if (!canReadNotes(actor)) return c.json({ error: "Notes are not available for this person." }, 403);
  const q = c.req.valid("query").q;
  // No query vector in this slice: an empty query answers with nothing,
  // exactly what searchNotes does with no terms to match.
  const notes = q.trim() ? searchNotes(actor, q).map(({ id, title, scope, path, snippet }) => ({ id, title, scope, path, snippet })) : [];
  return c.json({ notes }, 200);
});

const readRoute = createRoute({
  method: "get",
  path: "/{id}",
  tags: ["Notes"],
  summary: "Read one note",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "note-a1b2c3") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ id: z.string(), title: z.string(), scope: z.enum(["person", "household"]), path: z.string(), content: z.string(), body: z.string().describe("The note text without its front matter, what the editor shows"), writable: z.boolean().describe("False for a read-only source or a household note this person may not change"), hash: z.string() }) } }, description: "The note's full text and its sha256 hex digest." },
    ...errorResponses({ 401: "Sign in first", 403: "Notes are not available for this person", 404: "Note not found" }),
  },
});
notesRoutes.openapi(readRoute, (c) => {
  const actor = notesActorOf(c.get("person"));
  if (!canReadNotes(actor)) return c.json({ error: "Notes are not available for this person." }, 403);
  const note = readNote(actor, c.req.valid("param").id);
  // Someone else's note id reads as "not there," never as a permission
  // leak: unknown id and another person's id share one 404.
  if (!note) return c.json({ error: "Note not found." }, 404);
  const hash = createHash("sha256").update(note.content).digest("hex");
  return c.json({ id: note.id, title: note.title, scope: note.scope, path: note.path, content: note.content, body: noteBodyOf(note.content), writable: canWriteNote(actor, note.scope), hash }, 200);
});
const importRoute = createRoute({
  method: "post",
  path: "/import",
  tags: ["Notes"],
  summary: "Import a folder of markdown notes",
  description: "Copies the markdown files of a folder inside the person's projects folder into their vault (or the household vault for an admin). Never overwrites a note; one undo covers the whole import.",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: z.object({ source: z.string().describe("Folder path inside your projects folder, such as \"my-notes\""), scope: z.enum(["person", "household"]).default("person").describe("Whose vault receives the notes") }) } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({
      imported: z.number().int().describe("How many notes were added"),
      skipped: z.array(z.object({ path: z.string(), reason: z.string() })).describe("Files left out, with the reason (first 500)"),
      skipped_total: z.number().int().describe("How many files were left out in all"),
      collisions: z.array(z.object({ from: z.string(), to: z.string() })).describe("Files renamed because a note already had the name"),
      undo_id: z.string().nullable().describe("The undo receipt for this import, or null when nothing was added"),
    }) } }, description: "What the import did." },
    ...errorResponses({ 400: "The folder path is not valid", 401: "Sign in first", 403: "This person may not import, or the folder is not allowed", 404: "The folder is not there" }),
  },
});
notesRoutes.openapi(importRoute, (c) => {
  const body = c.req.valid("json");
  const result = importNotesFolder(notesActorOf(c.get("person")), { sourceDir: body.source, scope: body.scope });
  if (!result.ok) return c.json({ error: result.error }, result.status as 400 | 403 | 404);
  return c.json({ imported: result.imported, skipped: result.skipped, skipped_total: result.skippedTotal, collisions: result.collisions, undo_id: result.undoId }, 200);
});

const saveBodySchema = z.object({ title: z.string().max(NOTE_TITLE_MAX).describe("The note's title"), body: z.string().max(NOTE_BODY_MAX).describe("The note text in markdown"), expected_hash: z.string().describe("The hash the note had when it was opened; a different hash means it changed since") });
const savedSchema = z.object({ id: z.string(), hash: z.string().describe("The new sha256 hex digest, to send with the next save") });
const saveRoute = createRoute({
  method: "put",
  path: "/{id}",
  tags: ["Notes"],
  summary: "Save an edit to a note",
  description: "Replaces a note's title and text through the same write path the notes tools use: one commit, one undo receipt, one audit row. A stale hash answers 409 and changes nothing.",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "note-a1b2c3"), body: { content: { "application/json": { schema: saveBodySchema } } } },
  responses: {
    200: { content: { "application/json": { schema: savedSchema } }, description: "Saved." },
    ...errorResponses({ 400: "The title is empty", 401: "Sign in first", 403: "Notes are not available, the note is read only, or household notes need an admin", 404: "Note not found", 409: "The note changed since it was opened", 500: "The note could not be written" }),
  },
});
notesRoutes.openapi(saveRoute, (c) => {
  const body = c.req.valid("json");
  const result = saveNoteFromEditor(c.get("person"), { ref: c.req.valid("param").id, title: body.title, body: body.body, expectedHash: body.expected_hash });
  if (!result.ok) return c.json({ error: result.error }, result.status as 400 | 403 | 404 | 409 | 500);
  return c.json({ id: result.id, hash: result.hash }, 200);
});

const createRouteDef = createRoute({
  method: "post",
  path: "/",
  tags: ["Notes"],
  summary: "Create a note",
  description: "Writes a new note through the same path as the notes_create tool. The household vault takes an admin's write only.",
  middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: z.object({ title: z.string().max(NOTE_TITLE_MAX), body: z.string().max(NOTE_BODY_MAX).default(""), vault: z.enum(["person", "household"]).default("person") }) } } } },
  responses: {
    201: { content: { "application/json": { schema: savedSchema } }, description: "Created." },
    ...errorResponses({ 400: "The title is empty", 401: "Sign in first", 403: "Notes are not available, or household notes need an admin", 500: "The note could not be written" }),
  },
});
notesRoutes.openapi(createRouteDef, (c) => {
  const body = c.req.valid("json");
  const result = createNoteFromEditor(c.get("person"), body);
  if (!result.ok) return c.json({ error: result.error }, result.status as 400 | 403 | 500);
  return c.json({ id: result.id, hash: result.hash }, 201);
});

const commitParamSchema = z.object({ id: z.string().describe("The note's stable id"), commit: z.string().describe("A version id from the history list (7 to 40 hex characters)") });
const historyRoute = createRoute({
  method: "get",
  path: "/{id}/history",
  tags: ["Notes"],
  summary: "List a note's saved versions",
  description: "The note's own commits in its vault, newest first, at most 50: a short id, the time and the one-line message. File content is never listed.",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "note-a1b2c3") },
  responses: {
    200: { content: { "application/json": { schema: z.object({ versions: z.array(z.object({ commit: z.string().describe("Short version id"), time: z.string().describe("When it was saved, ISO 8601"), message: z.string().describe("The one-line save message") })) }) } }, description: "Saved versions, newest first." },
    ...errorResponses({ 401: "Sign in first", 403: "Notes are not available for this person", 404: "Note not found" }),
  },
});
notesRoutes.openapi(historyRoute, (c) => {
  const result = noteHistory(notesActorOf(c.get("person")), c.req.valid("param").id);
  if (!result.ok) return c.json({ error: result.error }, result.status as 403 | 404);
  return c.json({ versions: result.value }, 200);
});

const versionRoute = createRoute({
  method: "get",
  path: "/{id}/history/{commit}",
  tags: ["Notes"],
  summary: "Read one old version of a note",
  middleware: [requireAuth] as const,
  request: { params: commitParamSchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ commit: z.string(), time: z.string(), title: z.string(), body: z.string().describe("The note text of that version, read only") }) } }, description: "That version's title and text." },
    ...errorResponses({ 400: "The version id is not valid", 401: "Sign in first", 403: "Notes are not available for this person", 404: "Note or version not found" }),
  },
});
notesRoutes.openapi(versionRoute, (c) => {
  const { id, commit } = c.req.valid("param");
  const result = noteVersion(notesActorOf(c.get("person")), id, commit);
  if (!result.ok) return c.json({ error: result.error }, result.status as 400 | 403 | 404);
  return c.json(result.value, 200);
});

const restoreRoute = createRoute({
  method: "post",
  path: "/{id}/restore",
  tags: ["Notes"],
  summary: "Restore an old version of a note",
  description: "Writes the old version as a new save through the editor's save path: one new commit, one audit row, one undo receipt, and the older commits stay. A stale hash answers 409 and changes nothing.",
  middleware: [requireAuth] as const,
  request: { params: idParamSchema("id", "note-a1b2c3"), body: { content: { "application/json": { schema: z.object({ commit: z.string().describe("The version id to restore"), hash: z.string().describe("The hash the note had when it was opened") }) } } } },
  responses: {
    200: { content: { "application/json": { schema: savedSchema } }, description: "Restored as a new save." },
    ...errorResponses({ 400: "The version id is not valid", 401: "Sign in first", 403: "Notes are not available, the note is read only, or household notes need an admin", 404: "Note or version not found", 409: "The note changed since it was opened", 500: "The note could not be written" }),
  },
});
notesRoutes.openapi(restoreRoute, (c) => {
  const body = c.req.valid("json");
  const result = restoreNoteVersion(c.get("person"), c.req.valid("param").id, body.commit, body.hash);
  if (!result.ok) return c.json({ error: result.error }, result.status as 400 | 403 | 404 | 409 | 500);
  return c.json({ id: result.id, hash: result.hash }, 200);
});
