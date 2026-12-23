// HOME-08: the memory vs notes boundary. A note is what a person chose to
// keep: it never fades and only its owner deletes it. A memory is what the
// assistant learned: short facts that can fade, merge or be purged.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { conversationTurns, conversations, memoryRecords, noteChunks, notes, people } from "@/db/schema";
import { setNotesDataRootForTests, vaultPath } from "@/lib/notes/vault";
import { indexVault } from "@/lib/notes/index";
import { demoteNeverRecalledDurables, forget, forgetByIds, remember, runMaintenance, supersedeInFavorOfExisting, tombstoneMemoryRecords } from "@/lib/memory";
import { forgetFromConversation } from "@/lib/forgetCommand";
import { runRetention } from "@/lib/conversationHistory";
import { promoteMemoryToNote, promotedNoteIdOf, recallNoteItems } from "@/lib/notes/boundary";
import { companionOfSource } from "@/lib/memoryIngestion";
import { supersede } from "@/lib/memory";
import { rmSync as rm, utimesSync, statSync } from "node:fs";
import { searchNotes } from "@/lib/notes/search";
import { notesVaultSignature } from "@/lib/notes/index";
import { dropShownPointers } from "@/lib/notes/boundary";
import { list as listTurns } from "@/lib/conversationHistory";
import { splitOwnWrites } from "@/lib/memoryJudge";
import { vectorToBuffer } from "@/lib/memory";
import { noteEmbeddings } from "@/db/schema";
import { contextToMessages } from "@/lib/turnMachine/messages";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

let root = "";
const now = new Date().toISOString();
const person = (id: string, role = "adult") => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
const actorOf = (id: string) => db.select().from(people).where(eq(people.id, id)).get() as PersonRow;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-boundary-")); setNotesDataRootForTests(root); resetDb();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  for (const p of [person("person-a1aaaa", "owner"), person("person-a2aaaa"), person("person-kidaaa", "child")]) db.insert(people).values(p as never).run();
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });

function note(owner: string, path: string, title: string, body: string): string {
  const file = vaultPath(root, { scope: "person", ownerPersonId: owner }, path); mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `---\ntitle: ${title}\nchild_disclosure: adult_only\ntags: []\n---\n# Steps\n\n${body}\n`);
  return file;
}
function mem(owner: string, text: string, over: Partial<Parameters<typeof remember>[1]> = {}) {
  const made = remember(actorOf(owner), { text, category: "fact", tier: "episodic", scope: "person", person: owner, source: "turn-x", importance: 0.2, skip_dedupe: true, ...over });
  if (!made.ok) throw new Error(`setup failed: ${made.error}`);
  return made.value.id;
}
const age = (id: string, days: number) => { const old = new Date(Date.now() - days * 86_400_000).toISOString(); db.update(memoryRecords).set({ createdAt: old, lastUsedAt: old, uses: 0 }).where(eq(memoryRecords.id, id)).run(); };
const noteCounts = () => ({ notes: db.select().from(notes).all().length, chunks: db.select().from(noteChunks).all().length });

describe("purge, forget and retention never touch notes", () => {
  test("every memory purge, forget, fade and retention path leaves notes, their tables and their files", () => {
    const files = [note("person-a1aaaa", "soundbar.md", "Soundbar fix", "unplug the soundbar then hold input for ten seconds"), note("person-a1aaaa", "tax.md", "Tax", "the invoice folder is in the blue box")];
    indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" });
    const before = noteCounts(); expect(before.notes).toBe(2);
    const bodies = files.map((f) => readFileSync(f, "utf8"));

    const ids = [mem("person-a1aaaa", "likes tea"), mem("person-a1aaaa", "likes jam"), mem("person-a1aaaa", "likes rice"), mem("person-a1aaaa", "likes pie")];
    for (const id of ids) age(id, 400);
    runMaintenance(); demoteNeverRecalledDurables(); runRetention();
    forgetByIds(actorOf("person-a1aaaa"), [ids[0]!]);
    tombstoneMemoryRecords([ids[1]!]);
    supersedeInFavorOfExisting(ids[2]!, ids[3]!);
    forgetFromConversation(actorOf("person-a1aaaa"), "no-such-conversation", null, "no-such-turn");
    const result = forget(actorOf("person-a1aaaa"), "person-a1aaaa"); expect(result.ok).toBe(true);

    expect(db.select().from(memoryRecords).where(eq(memoryRecords.status, "active")).all()).toHaveLength(0);
    expect(noteCounts()).toEqual(before);
    files.forEach((f, i) => { expect(existsSync(f)).toBe(true); expect(readFileSync(f, "utf8")).toBe(bodies[i]!); });
  });
});

describe("recallNoteItems: notes beside memories, labelled", () => {
  const seed = () => {
    note("person-a1aaaa", "soundbar.md", "Soundbar fix", "unplug the soundbar then hold input for ten seconds");
    note("person-a1aaaa", "boiler.md", "Boiler", "the soundbar shares a plug with the boiler");
    note("person-a2aaaa", "private.md", "Soundbar secret", "soundbar secret of another person");
    indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" }); indexVault({ scope: "person", ownerPersonId: "person-a2aaaa" });
  };
  const base = { ageBand: "adult" as const, anonymous: false, memoryOff: false };
  test("an adult gets matching notes as note-labelled items with title and a short excerpt", async () => {
    seed();
    const items = recallNoteItems(actorOf("person-a1aaaa"), "soundbar", base);
    expect(items.length).toBeGreaterThan(0); expect(items.length).toBeLessThanOrEqual(3);
    for (const item of items) { expect(item.recalledAs).toBe("note"); expect(item.source).toBe("memory"); expect(item.text.length).toBeLessThanOrEqual(260); }
    expect(items.some((i) => i.text.startsWith("Soundbar fix"))).toBe(true);
    expect(items.some((i) => i.text.includes("another person"))).toBe(false);
  });
  test("never on a child-band, anonymous or memory-off turn, nor for a person without notes access", () => {
    seed();
    expect(recallNoteItems(actorOf("person-a1aaaa"), "soundbar", { ...base, ageBand: "child" })).toEqual([]);
    expect(recallNoteItems(actorOf("person-a1aaaa"), "soundbar", { ...base, ageBand: "teen" })).toEqual([]);
    expect(recallNoteItems(actorOf("person-a1aaaa"), "soundbar", { ...base, anonymous: true })).toEqual([]);
    expect(recallNoteItems(actorOf("person-a1aaaa"), "soundbar", { ...base, memoryOff: true })).toEqual([]);
    expect(recallNoteItems(actorOf("person-kidaaa"), "soundbar", base)).toEqual([]);
  });
  test("a query that matches nothing adds nothing", () => { seed(); expect(recallNoteItems(actorOf("person-a1aaaa"), "zebra", base)).toEqual([]); });
  test("the prompt line says memory or note, and stays unlabelled when no note rode along", () => {
    const persona = { name: "Sage", voice: "warm", style: "clear" } as never;
    const plan = { age_band: "adult", moves: {}, max_sentences: 2, playfulness: "allowed" } as never;
    const signal = { primary_act: "inform", expressed_emotion: "neutral", emotion_intensity: "low", wants_advice: "no", target: "self" } as never;
    const item = (id: string, text: string, recalledAs?: "memory" | "note") => ({ id, text, source: "memory" as const, subjects: [], disclosure: "adult_only" as const, at: "2026-12-01T00:00:00Z", about: "Sage", ...(recalledAs ? { recalledAs } : {}) });
    const render = (items: ReturnType<typeof item>[]) => JSON.stringify(contextToMessages(items, "hi", persona, plan, signal, "written", [], false, "", "Sage", "", undefined, { id: "person-a1aaaa", name: "Sage" } as never));
    const labelled = render([item("m1", "likes tea", "memory"), item("n1", "Soundbar fix: unplug it", "note")]);
    expect(labelled).toContain("memory) likes tea"); expect(labelled).toContain("note) Soundbar fix: unplug it");
    expect(render([item("m1", "likes tea")])).not.toContain("memory) likes tea");
  });
});

describe("promoteMemoryToNote", () => {
  test("turns the memory into a pointer: source names the note, text is not copied into the note", () => {
    note("person-a1aaaa", "soundbar.md", "Soundbar fix", "hold input for ten seconds"); indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" });
    const noteId = db.select().from(notes).all()[0]!.id; const memId = mem("person-a1aaaa", "soundbar needs a reset");
    const before = readFileSync(vaultPath(root, { scope: "person", ownerPersonId: "person-a1aaaa" }, "soundbar.md"), "utf8");
    const result = promoteMemoryToNote(actorOf("person-a1aaaa"), memId, noteId);
    expect(result.ok).toBe(true);
    const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, memId)).get()!;
    expect(promotedNoteIdOf(row.source)).toBe(noteId); expect(row.status).toBe("active");
    expect(readFileSync(vaultPath(root, { scope: "person", ownerPersonId: "person-a1aaaa" }, "soundbar.md"), "utf8")).toBe(before);
  });
  test("a promoted memory never fades, merges or ends by date; an unpromoted twin does", () => {
    note("person-a1aaaa", "soundbar.md", "Soundbar fix", "hold input"); indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" });
    const noteId = db.select().from(notes).all()[0]!.id;
    const kept = mem("person-a1aaaa", "keep me", { category: "state", valid_to: "2020-01-01T00:00:00.000Z" }); const twin = mem("person-a1aaaa", "fade me", { category: "state", valid_to: "2020-01-01T00:00:00.000Z" });
    const keptFact = mem("person-a1aaaa", "also keep", { category: "project" }); const twinFact = mem("person-a1aaaa", "also fade", { category: "project" });
    const keptDurable = mem("person-a1aaaa", "durable keep", { category: "project", tier: "durable" });
    for (const id of [kept, twin, keptFact, twinFact, keptDurable]) age(id, 400);
    expect(promoteMemoryToNote(actorOf("person-a1aaaa"), kept, noteId).ok).toBe(true);
    expect(promoteMemoryToNote(actorOf("person-a1aaaa"), keptFact, noteId).ok).toBe(true);
    expect(promoteMemoryToNote(actorOf("person-a1aaaa"), keptDurable, noteId).ok).toBe(true);
    runMaintenance(); demoteNeverRecalledDurables();
    expect(supersedeInFavorOfExisting(keptFact, twinFact)).toBe(false);
    const status = (id: string) => db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!;
    expect(status(kept).status).toBe("active"); expect(status(keptFact).status).toBe("active"); expect(status(keptDurable).tier).toBe("durable");
    expect(status(twin).status).toBe("archived"); expect(status(twinFact).status).toBe("archived");
  });
  test("refuses a note the actor cannot read, another person's memory, and an unknown id", () => {
    note("person-a2aaaa", "p.md", "Private", "x"); indexVault({ scope: "person", ownerPersonId: "person-a2aaaa" });
    const theirNote = db.select().from(notes).all()[0]!.id; const mine = mem("person-a1aaaa", "my fact"); const theirs = mem("person-a2aaaa", "their fact");
    expect(promoteMemoryToNote(actorOf("person-a2aaaa"), mine, theirNote).ok).toBe(false);
    expect(promoteMemoryToNote(actorOf("person-a1aaaa"), mine, theirNote).ok).toBe(false);
    note("person-a1aaaa", "m.md", "Mine", "y"); indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" });
    const myNote = db.select().from(notes).where(eq(notes.ownerPersonId, "person-a1aaaa")).get()!.id;
    expect(promoteMemoryToNote(actorOf("person-a2aaaa"), theirs, myNote).ok).toBe(false);
    expect(promoteMemoryToNote(actorOf("person-a1aaaa"), "nope", myNote).ok).toBe(false);
  });
  test("recall shows the note instead of the promoted memory", () => {
    note("person-a1aaaa", "soundbar.md", "Soundbar fix", "hold input for ten seconds"); indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" });
    const noteId = db.select().from(notes).all()[0]!.id;
    const items = recallNoteItems(actorOf("person-a1aaaa"), "unrelated words", { ageBand: "adult", anonymous: false, memoryOff: false, include: [noteId] });
    expect(items).toHaveLength(1); expect(items[0]!.text.startsWith("Soundbar fix")).toBe(true); expect(items[0]!.recalledAs).toBe("note");
  });
});

describe("review fixes: failures, gates, labels, pointers", () => {
  const base = { ageBand: "adult" as const, anonymous: false, memoryOff: false };
  const seed = () => { note("person-a1aaaa", "soundbar.md", "Soundbar fix", "unplug the soundbar then hold input for ten seconds"); indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" }); return db.select().from(notes).all()[0]!.id; };

  test("a note whose file was deleted never fails recall and never shows", () => {
    const noteId = seed(); rm(vaultPath(root, { scope: "person", ownerPersonId: "person-a1aaaa" }, "soundbar.md"));
    expect(recallNoteItems(actorOf("person-a1aaaa"), "soundbar", { ...base, include: [noteId] })).toEqual([]);
  });
  test("a broken index or vault degrades to no notes instead of throwing", () => {
    seed(); setNotesDataRootForTests("/dev/null/not-a-folder");
    expect(() => recallNoteItems(actorOf("person-a1aaaa"), "soundbar", base)).not.toThrow();
    expect(recallNoteItems(actorOf("person-a1aaaa"), "soundbar", base)).toEqual([]);
  });
  test("notes are withheld whenever memories are: robot surface, voice mismatch, failed scene gate, withhold-sensitive", () => {
    seed();
    expect(recallNoteItems(actorOf("person-a1aaaa"), "soundbar", base)).not.toEqual([]);
    for (const gate of [{ surface: "robot" }, { voiceMatchDisagreed: true }, { sceneGate: false }, { withholdSensitive: true }]) {
      expect(recallNoteItems(actorOf("person-a1aaaa"), "soundbar", { ...base, ...gate })).toEqual([]);
    }
    expect(recallNoteItems(actorOf("person-a1aaaa"), "soundbar", { ...base, surface: "chat", sceneGate: true, voiceMatchDisagreed: false })).not.toEqual([]);
  });
  test("a note line carries no about-the-household label", () => {
    const [item] = recallNoteItems(actorOf("person-a1aaaa"), "soundbar", base).length ? [] : (seed(), recallNoteItems(actorOf("person-a1aaaa"), "soundbar", base));
    expect(item!.about).toBeUndefined();
    const persona = { name: "Sage", voice: "warm", style: "clear" } as never;
    const plan = { age_band: "adult", moves: {}, max_sentences: 2, playfulness: "allowed" } as never;
    const signal = { primary_act: "inform", expressed_emotion: "neutral", emotion_intensity: "low", wants_advice: "no", target: "self" } as never;
    const out = JSON.stringify(contextToMessages([item!], "hi", persona, plan, signal, "written", [], false, "", "Sage", "", undefined, { id: "person-a1aaaa", name: "Sage" } as never));
    expect(out).toContain("(note) Soundbar fix"); expect(out).not.toContain("about the household");
  });
  test("the excerpt is the first 160 characters of the body, never front matter, also for an included note", () => {
    const long = "alpha ".repeat(60);
    note("person-a1aaaa", "long.md", "Long one", long); indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" });
    const noteId = db.select().from(notes).all()[0]!.id;
    const [item] = recallNoteItems(actorOf("person-a1aaaa"), "", { ...base, include: [noteId] });
    expect(item!.text.startsWith("Long one: ")).toBe(true);
    expect(item!.text).not.toContain("child_disclosure"); expect(item!.text).not.toContain("---");
    expect(item!.text.slice("Long one: ".length)).toBe(("# Steps " + long).replace(/\s+/g, " ").trim().slice(0, 160));
  });
  test("a companion actor reads only its person's notes", () => {
    note("person-a1aaaa", "soundbar.md", "Soundbar fix", "unplug the soundbar"); note("person-a2aaaa", "other.md", "Soundbar other", "soundbar of someone else");
    indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" }); indexVault({ scope: "person", ownerPersonId: "person-a2aaaa" });
    const items = recallNoteItems({ id: "synth-1", role: "adult", companionOf: "person-a1aaaa" } as never, "soundbar", base);
    expect(items.map((i) => i.text.split(":")[0])).toEqual(["Soundbar fix"]);
  });
  test("a teen never gets household notes: withheld by band, and by the store's own disclosure rule", () => {
    const file = vaultPath(root, { scope: "household", ownerPersonId: null }, "wifi.md"); mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "---\ntitle: Wifi\nchild_disclosure: adult_only\ntags: []\n---\n# Wifi\n\nthe wifi password lives in the drawer\n");
    db.insert(people).values(person("person-teenaa", "teen") as never).run();
    expect(recallNoteItems(actorOf("person-teenaa"), "wifi", { ...base, ageBand: "teen" })).toEqual([]);
    expect(recallNoteItems(actorOf("person-teenaa"), "wifi", base)).toEqual([]); // even if the band were wrong, adult_only stays hidden
    expect(recallNoteItems(actorOf("person-a1aaaa"), "wifi", base)).not.toEqual([]);
  });
  test("a dangling pointer (its note deleted) fades like any memory; a live one does not", () => {
    const noteId = seed(); const kept = mem("person-a1aaaa", "kept fact", { category: "project" }); const dangling = mem("person-a1aaaa", "dangling fact", { category: "project" });
    age(kept, 400); age(dangling, 400);
    expect(promoteMemoryToNote(actorOf("person-a1aaaa"), kept, noteId).ok).toBe(true);
    expect(promoteMemoryToNote(actorOf("person-a1aaaa"), dangling, noteId).ok).toBe(true);
    db.update(memoryRecords).set({ source: `note:gone-note#turn-x` }).where(eq(memoryRecords.id, dangling)).run();
    runMaintenance();
    const state = (id: string) => db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!;
    expect(state(kept).status).toBe("active"); expect(state(dangling).status).toBe("archived");
  });
  test("promotion keeps the original source: a companion-bound memory stays bound, and a correction keeps the pointer", () => {
    const noteId = seed();
    db.insert(conversations).values({ id: "conv-c", personId: "person-a1aaaa", companionId: "synth-zz", title: "t", surface: "chat", createdAt: now, updatedAt: now, hlc: "1:0:t" } as never).run();
    db.insert(conversationTurns).values({ id: "turn-c", conversationId: "conv-c", personId: "person-a1aaaa", surface: "chat", userText: "u", replyText: "r", source: "model", safetyAction: "allow", createdAt: now, hlc: "1:1:t" } as never).run();
    const id = mem("person-a1aaaa", "bound fact", { source: "turn-c" });
    expect(companionOfSource("turn-c")).toBe("synth-zz");
    expect(promoteMemoryToNote(actorOf("person-a1aaaa"), id, noteId).ok).toBe(true);
    const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!;
    expect(row.source).toBe(`note:${noteId}#turn-c`); expect(companionOfSource(row.source)).toBe("synth-zz");
    const fixed = supersede(actorOf("person-a1aaaa"), id, { text: "bound fact, corrected", source: "turn-new" } as never);
    expect(fixed.ok).toBe(true);
    if (fixed.ok) expect(db.select().from(memoryRecords).where(eq(memoryRecords.id, fixed.value.created.id)).get()!.source).toBe(`note:${noteId}#turn-c`);
  });
  test("a missing memory and another person's memory get the same refusal", () => {
    const noteId = seed(); const theirs = mem("person-a2aaaa", "their fact");
    const a = promoteMemoryToNote(actorOf("person-a1aaaa"), theirs, noteId); const b = promoteMemoryToNote(actorOf("person-a1aaaa"), "no-such-id", noteId);
    expect(a).toEqual(b);
  });
  test("indexing is skipped while a vault is unchanged and runs again when a file changes", () => {
    seed(); const dir = vaultPath(root, { scope: "person", ownerPersonId: "person-a1aaaa" }, "soundbar.md");
    // Proof of the skip: with the files untouched, a pass does not re-read them, so a hash changed behind its back stays changed.
    sqlite.exec("UPDATE notes SET content_hash = 'tampered'");
    for (let i = 0; i < 3; i++) indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" });
    expect(sqlite.query("SELECT content_hash AS h FROM notes").get()).toEqual({ h: "tampered" });
    writeFileSync(dir, "---\ntitle: Soundbar fix\nchild_disclosure: adult_only\ntags: []\n---\n# Steps\n\nchanged text here\n");
    indexVault({ scope: "person", ownerPersonId: "person-a1aaaa" });
    expect(sqlite.query("SELECT count(*) AS n FROM note_chunks WHERE text LIKE '%changed text%'").get()).toEqual({ n: 1 });
  });
});

describe("round three", () => {
  const A1 = "person-a1aaaa", A2 = "person-a2aaaa";
  const base = { ageBand: "adult" as const, anonymous: false, memoryOff: false };
  const seedNote = (owner: string, path: string, title: string, body: string) => { note(owner, path, title, body); indexVault({ scope: "person", ownerPersonId: owner }); };
  const bulkEmbeddings = (noteId: string, count: number, vector: number[]) => {
    const buf = vectorToBuffer(vector);
    sqlite.transaction(() => {
      for (let i = 0; i < count; i++) {
        sqlite.query("INSERT INTO note_chunks(id, note_id, ordinal, heading, text) VALUES(?,?,?,?,?)").run(`${noteId}:bulk${i}`, noteId, 1000 + i, "", "bulk");
        sqlite.query("INSERT INTO note_embeddings(chunk_id, model, vector) VALUES(?,?,?)").run(`${noteId}:bulk${i}`, "test-embed", buf);
      }
    })();
  };

  test("another person's thousands of embeddings never crowd out the actor's own notes", () => {
    seedNote(A2, "other.md", "Other", "other body"); const other = db.select().from(notes).where(eq(notes.ownerPersonId, A2)).get()!.id;
    bulkEmbeddings(other, 5100, [0, 1, 0]);
    seedNote(A1, "mine.md", "Mine", "my body"); const mine = db.select().from(notes).where(eq(notes.ownerPersonId, A1)).get()!;
    const chunk = db.select().from(noteChunks).where(eq(noteChunks.noteId, mine.id)).get()!;
    db.insert(noteEmbeddings).values({ chunkId: chunk.id, model: "test-embed", vector: vectorToBuffer([1, 0, 0]) }).run();
    const hits = searchNotes(actorOf(A1), "zzzunmatched", { queryVector: { vector: new Float32Array([1, 0, 0]), model: "test-embed" } });
    expect(hits.map((h) => h.id)).toEqual([mine.id]);
  });
  test("hitting the scan cap on the actor's own rows logs a warning", () => {
    seedNote(A1, "mine.md", "Mine", "my body"); const mine = db.select().from(notes).all()[0]!.id;
    bulkEmbeddings(mine, 5100, [1, 0, 0]);
    const seen: string[] = []; const original = console.warn; console.warn = (...args: unknown[]) => { seen.push(args.join(" ")); };
    try { searchNotes(actorOf(A1), "zzzunmatched", { queryVector: { vector: new Float32Array([1, 0, 0]), model: "test-embed" } }); } finally { console.warn = original; }
    expect(seen.some((line) => line.includes("embedding scan cap"))).toBe(true);
  });

  test("a pointer memory is dropped only when its note was shown; otherwise it recalls with its own text", () => {
    seedNote(A1, "soundbar.md", "Soundbar fix", "hold input"); const noteId = db.select().from(notes).all()[0]!.id;
    const pointer = { record: { id: "m1", source: `note:${noteId}#turn-x` } }; const plain = { record: { id: "m2", source: "turn-y" } };
    const dangling = { record: { id: "m3", source: "note:gone-note#turn-z" } };
    const shown = recallNoteItems(actorOf(A1), "", { ...base, include: [noteId] });
    expect(dropShownPointers([pointer, plain, dangling], shown).map((m) => m.record.id)).toEqual(["m2", "m3"]);
    for (const gate of [{ ageBand: "child" as const }, { ageBand: "teen" as const }, { anonymous: true }, { withholdSensitive: true }, { memoryOff: true }]) {
      const withheld = recallNoteItems(actorOf(A1), "", { ...base, ...gate, include: [noteId] });
      expect(withheld).toEqual([]);
      expect(dropShownPointers([pointer, plain, dangling], withheld).map((m) => m.record.id)).toEqual(["m1", "m2", "m3"]);
    }
  });

  test("the vault signature skips a file deleted between listing and stat", () => {
    seedNote(A1, "mine.md", "Mine", "my body"); const real = vaultPath(root, { scope: "person", ownerPersonId: A1 }, "mine.md");
    expect(() => notesVaultSignature([real, join(root, "vanished.md")], { scope: "person", ownerPersonId: A1 })).not.toThrow();
  });
  test("a same-size, same-mtime content change still refreshes the index", () => {
    seedNote(A1, "mine.md", "Mine", "alpha body one"); const file = vaultPath(root, { scope: "person", ownerPersonId: A1 }, "mine.md");
    const before = statSync(file);
    writeFileSync(file, readFileSync(file, "utf8").replace("alpha body one", "bravo body two"));
    utimesSync(file, before.atimeMs / 1000, before.mtimeMs / 1000);
    expect(statSync(file).size).toBe(before.size);
    indexVault({ scope: "person", ownerPersonId: A1 });
    expect(sqlite.query("SELECT count(*) AS n FROM note_chunks WHERE text LIKE '%bravo body two%'").get()).toEqual({ n: 1 });
  });

  const turn = (id: string, conv: string, person: string, text: string) => db.insert(conversationTurns).values({ id, conversationId: conv, personId: person, surface: "chat", userText: text, replyText: "ok", source: "model", safetyAction: "allow", createdAt: new Date().toISOString(), hlc: `1:${id}:t` } as never).run();
  const promoted = (text: string, turnId: string) => {
    seedNote(A1, `n-${turnId}.md`, "Kept", "kept body"); const noteId = db.select().from(notes).where(eq(notes.path, `n-${turnId}.md`)).get()!.id;
    const id = mem(A1, text, { source: turnId }); expect(promoteMemoryToNote(actorOf(A1), id, noteId).ok).toBe(true); return id;
  };
  const conv = (id: string) => db.insert(conversations).values({ id, personId: A1, companionId: null, title: "t", surface: "chat", createdAt: now, updatedAt: now, hlc: "1:0:t" } as never).run();

  test("\"forget that\" reaches a promoted memory of the previous turn", () => {
    conv("conv-f"); turn("turn-prev", "conv-f", A1, "my cat is called Biscuit"); turn("turn-now", "conv-f", A1, "forget that");
    const id = promoted("The cat is called Biscuit", "turn-prev");
    const out = forgetFromConversation(actorOf(A1), "conv-f", null, "turn-now");
    expect(out.forgotten).toEqual(["The cat is called Biscuit"]);
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!.status).toBe("archived");
  });
  test("\"forget what I told you about X\" reaches a promoted memory", () => {
    conv("conv-t"); turn("turn-old", "conv-t", A1, "my cat is called Biscuit"); turn("turn-now2", "conv-t", A1, "forget it");
    const id = promoted("The cat is called Biscuit", "turn-old");
    const out = forgetFromConversation(actorOf(A1), "conv-t", "the cat Biscuit", "turn-now2");
    expect(out.forgotten).toContain("The cat is called Biscuit");
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!.status).toBe("archived");
  });
  test("turn provenance (memory_ids) still lists a promoted memory under its turn", () => {
    conv("conv-p"); turn("turn-p", "conv-p", A1, "likes jam"); const id = promoted("Likes jam", "turn-p");
    const row = listTurns(actorOf(A1)).find((t) => t.id === "turn-p")!;
    expect(row.memory_ids).toEqual([id]);
  });
  test("the judge still sees a promoted memory as this turn's own write", () => {
    const pointer = { record: { id: "m1", source: "note:n1#turn-x" } };
    expect(splitOwnWrites([pointer], [], "turn-x", [], false).ownWrites).toEqual([pointer]);
  });
});
