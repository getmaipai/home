import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { noteEmbeddings, people, settingsValues } from "@/db/schema";
import { setNotesDataRootForTests, vaultPath } from "@/lib/notes/vault";
import { indexVault } from "@/lib/notes/index";
import { embedPendingNoteChunks, searchNotes } from "@/lib/notes/search";
import { vectorToBuffer } from "@/lib/memory";
import { resetDb } from "../reset-db";

let root = "";
const now = new Date().toISOString();
const adult = (id: string, role = "adult") => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-search-")); setNotesDataRootForTests(root); resetDb();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  for (const p of [adult("a1"), adult("a2"), adult("kid", "child")]) db.insert(people).values(p as never).run();
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });
function note(scope: "person" | "household", owner: string | null, path: string, title: string, body: string, disclosure = "adult_only") {
  const file = vaultPath(root, { scope, ownerPersonId: owner }, path); mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `---\ntitle: ${title}\nchild_disclosure: ${disclosure}\ntags: []\n---\n# Details\n\n${body}\n`);
}
/** A deterministic embedder: one axis per keyword, so tests control closeness exactly. */
const AXES = ["puppy", "invoice", "garden"];
const vec = (text: string) => AXES.map((word) => (text.toLowerCase().includes(word) ? 1 : 0));
const embedder = async (texts: string[]) => ({ ok: true as const, model: "test-embed", vectors: texts.map(vec) });
const actor = (id: string, role = "adult") => ({ id, role }) as never;

describe("embedPendingNoteChunks", () => {
  test("embeds every chunk that has no vector, then nothing the second time", async () => {
    note("person", "a1", "dog.md", "Dog", "the puppy needs shots"); note("person", "a1", "tax.md", "Tax", "the invoice is due");
    indexVault({ scope: "person", ownerPersonId: "a1" });
    expect(await embedPendingNoteChunks(embedder)).toBe(2);
    expect(db.select().from(noteEmbeddings).all()).toHaveLength(2);
    expect(await embedPendingNoteChunks(embedder)).toBe(0);
  });
  test("the real embed() result shape (payload under value) is read too", async () => {
    note("person", "a1", "dog.md", "Dog", "the puppy needs shots"); indexVault({ scope: "person", ownerPersonId: "a1" });
    expect(await embedPendingNoteChunks(async (texts) => ({ ok: true as const, value: { model: "test-embed", vectors: texts.map(vec) } }))).toBe(1);
    expect(db.select().from(noteEmbeddings).all()).toHaveLength(1);
  });
  test("a failed embedder writes nothing and reports 0", async () => {
    note("person", "a1", "dog.md", "Dog", "the puppy needs shots"); indexVault({ scope: "person", ownerPersonId: "a1" });
    expect(await embedPendingNoteChunks(async () => ({ ok: false as const }))).toBe(0);
    expect(db.select().from(noteEmbeddings).all()).toHaveLength(0);
  });
});

describe("searchNotes hybrid", () => {
  const seed = async () => {
    note("person", "a1", "dog.md", "Dog", "the puppy needs shots");
    note("person", "a1", "tax.md", "Tax", "the invoice is due friday");
    note("person", "a1", "yard.md", "Yard", "garden beds and the invoice folder");
    indexVault({ scope: "person", ownerPersonId: "a1" }); await embedPendingNoteChunks(embedder);
  };
  test("with no query vector it answers exactly like the lexical search", async () => {
    await seed();
    const found = searchNotes(actor("a1"), "invoice");
    expect(found.map((n) => n.title).sort()).toEqual(["Tax", "Yard"]);
  });
  test("a note with no shared word is found through its vector", async () => {
    await seed();
    const found = searchNotes(actor("a1"), "dog medicine", { queryVector: { vector: Float32Array.from(vec("puppy")), model: "test-embed" } });
    expect(found.map((n) => n.title)).toContain("Dog");
  });
  test("a note both halves return ranks above a note only one half returns", async () => {
    await seed();
    const found = searchNotes(actor("a1"), "invoice", { queryVector: { vector: Float32Array.from(vec("invoice")), model: "test-embed" } });
    expect(found[0]!.title).toBe("Tax");
    expect(found.map((n) => n.title)).toContain("Yard");
  });
  test("vectors of a different model are ignored, never compared", async () => {
    await seed();
    const found = searchNotes(actor("a1"), "dog medicine", { queryVector: { vector: Float32Array.from(vec("puppy")), model: "some-other-model" } });
    expect(found).toEqual([]);
  });
  test("another person's closest note is never returned through the vector half", async () => {
    note("person", "a2", "secret.md", "Secret", "puppy puppy puppy"); indexVault({ scope: "person", ownerPersonId: "a2" });
    await embedPendingNoteChunks(embedder);
    expect(searchNotes(actor("a1"), "anything", { queryVector: { vector: Float32Array.from(vec("puppy")), model: "test-embed" } })).toEqual([]);
  });
  test("a child never gets an adult-only household note through the vector half", async () => {
    note("household", null, "meds.md", "Meds", "puppy medicine", "adult_only"); note("household", null, "walk.md", "Walk", "puppy walk rota", "child_ok");
    indexVault({ scope: "household" }); await embedPendingNoteChunks(embedder);
    db.insert(settingsValues).values({ scope: "person:kid", key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: now }).run();
    const titles = searchNotes(actor("kid", "child"), "x", { queryVector: { vector: Float32Array.from(vec("puppy")), model: "test-embed" } }).map((n) => n.title);
    expect(titles).toContain("Walk"); expect(titles).not.toContain("Meds");
  });
  test("a vector with no meaningful closeness (all zero) adds nothing", async () => {
    await seed();
    expect(searchNotes(actor("a1"), "zzzz", { queryVector: { vector: Float32Array.from([0, 0, 0]), model: "test-embed" } })).toEqual([]);
  });
});
