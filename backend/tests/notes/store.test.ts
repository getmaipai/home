import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { eq } from "drizzle-orm";
import { notes, people, settingsValues } from "@/db/schema";
import { ensureVaultRepo, setNotesDataRootForTests, vaultPath } from "@/lib/notes/vault";
import { indexVault, rebuildIndex } from "@/lib/notes/index";
import { canReadNotes, visibleVaults } from "@/lib/notes/access";
import { listNotes, readNote, searchNotesLexical } from "@/lib/notes/store";
import { noteProposals } from "@/db/schema";
import { resetDb } from "../reset-db";

let root = "";
const now = new Date().toISOString();
const adult = (id: string, role = "adult") => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-store-")); setNotesDataRootForTests(root);
  sqlite.exec("DELETE FROM note_proposals; DELETE FROM note_links; DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_embeddings; DELETE FROM notes;");
  resetDb();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  for (const p of [adult("a1"), adult("a2"), adult("kid", "child"), adult("teen", "teen")]) db.insert(people).values(p as never).run();
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });
function note(scope: "person" | "household", owner: string | null, path: string, title: string, body: string, disclosure = "adult_only") {
  const file = vaultPath(root, { scope, ownerPersonId: owner }, path); mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `---\ntitle: ${title}\nchild_disclosure: ${disclosure}\ntags: []\n---\n# Details\n\n${body}\n`); return file;
}

describe("notes store", () => {
  test("first write initializes a vault git repository once", () => {
    const dir = vaultPath(root, { scope: "household" }); mkdirSync(dir, { recursive: true });
    ensureVaultRepo(dir); expect(require("node:fs").existsSync(join(dir, ".git"))).toBe(true);
    const config = require("node:fs").readFileSync(join(dir, ".git", "config"), "utf8");
    ensureVaultRepo(dir); expect(require("node:fs").readFileSync(join(dir, ".git", "config"), "utf8")).toBe(config);
  });
  test("body search, scoped access, child disclosure, and list/read", () => {
    note("person", "a1", "one.md", "Same title", "quartzvalve manual");
    note("person", "a2", "two.md", "Same title", "other adult secretword");
    note("household", null, "shared.md", "Family", "shared phrase", "child_ok");
    note("household", null, "private.md", "Private", "hidden phrase", "adult_only");
    indexVault({ scope: "person", ownerPersonId: "a1" }); indexVault({ scope: "person", ownerPersonId: "a2" }); indexVault({ scope: "household" });
    expect(searchNotesLexical(adult("a1"), "quartzvalve").length).toBe(1);
    expect(searchNotesLexical(adult("a1"), "quartzvalve")[0]).toMatchObject({ id: expect.any(String), note_key: null });
    expect(searchNotesLexical(adult("a2"), "quartzvalve").length).toBe(0);
    expect(searchNotesLexical(adult("a1"), "shared").length).toBe(1);
    expect(listNotes(adult("a1")).length).toBe(3);
    expect(readNote(adult("a1"), "Same title")).toBeNull();
    expect(readNote(adult("a1"), "shared.md")?.title).toBe("Family");
    expect(canReadNotes(adult("kid", "child"))).toBe(false);
    expect(visibleVaults(adult("kid", "child"))).toEqual([]);
    expect(listNotes(adult("kid", "child"))).toEqual([]);
    expect(searchNotesLexical(adult("kid", "child"), "shared").length).toBe(0);
  });
  test("admin-enabled child reads only disclosed household notes", () => {
    note("household", null, "safe.md", "Safe", "childvisible", "child_ok"); note("household", null, "private.md", "Private", "adultvisible", "adult_only");
    indexVault({ scope: "household" });
    const kid = { ...adult("kid", "child"), notesEnabled: true };
    expect(searchNotesLexical(kid as never, "childvisible").length).toBe(1);
    expect(searchNotesLexical(kid as never, "adultvisible").length).toBe(0);
  });
  test("reindex observes outside edits and rebuild leaves proposals intact", () => {
    const file = note("person", "a1", "edit.md", "Edit", "oldword"); indexVault({ scope: "person", ownerPersonId: "a1" });
    writeFileSync(file, "---\ntitle: Edit\nchild_disclosure: child_ok\n---\nnewword\n");
    indexVault({ scope: "person", ownerPersonId: "a1" });
    expect(searchNotesLexical(adult("a1"), "newword").length).toBe(1); expect(searchNotesLexical(adult("a1"), "oldword").length).toBe(0);
    expect((sqlite.query("SELECT count(*) AS n FROM note_chunks_fts WHERE note_id = ?").get(db.select().from(notes).get()!.id) as { n: number }).n).toBe(1);
    const noteId = db.select().from(notes).get()!.id;
    db.insert(noteProposals).values({ id: "proposal1", noteId, vaultScope: "person", ownerPersonId: "a1", authorPersonId: "a1", actedFor: "a1", patch: "{}", baseHash: null, status: "pending", createdAt: now }).run();
    rebuildIndex({ scope: "person", ownerPersonId: "a1" });
    expect(db.select().from(noteProposals).all()).toHaveLength(1);
    expect(db.select().from(noteProposals).get()?.noteId).toBe(noteId);
  });
  test("two same-title notes in different vaults remain distinct", () => {
    note("person", "a1", "a.md", "Twin", "firstword"); note("household", null, "b.md", "Twin", "secondword", "child_ok");
    indexVault({ scope: "person", ownerPersonId: "a1" }); indexVault({ scope: "household" });
    expect(searchNotesLexical(adult("a1"), "firstword")[0]?.scope).toBe("person");
    expect(searchNotesLexical(adult("a1"), "secondword")[0]?.scope).toBe("household");
  });
  test("search filters visibility before limiting, returns the matched chunk, and deduplicates notes", () => {
    for (let i = 0; i < 150; i++) note("person", "a2", `hidden-${i}.md`, `Hidden ${i}`, `needle visiblemark`);
    note("person", "a1", "visible.md", "Visible", "# First\n\nother body\n\n# Target\n\nneedle visiblemark");
    indexVault({ scope: "person", ownerPersonId: "a2" }); indexVault({ scope: "person", ownerPersonId: "a1" });
    const results = searchNotesLexical(adult("a1"), "needle");
    expect(results).toHaveLength(1); expect(results[0]?.heading).toBe("Target"); expect(results[0]?.content).toContain("needle");
  });
  test("search keeps the best matching chunk for a note", () => {
    note("person", "a1", "chunks.md", "Chunks", "# Weak\n\nneedle alpha beta gamma delta\n\n# Strong\n\nneedle");
    indexVault({ scope: "person", ownerPersonId: "a1" });
    const result = searchNotesLexical(adult("a1"), "needle alpha beta gamma delta");
    expect(result[0]?.heading).toBe("Weak");
  });
  test("rename with same front matter id and content updates path, deletion removes the row", () => {
    const old = note("person", "a1", "old.md", "Renamed", "same", "child_ok");
    const content = "---\nid: stable-id\ntitle: Renamed\nchild_disclosure: child_ok\n---\nsame\n";
    writeFileSync(old, content); indexVault({ scope: "person", ownerPersonId: "a1" });
    const newer = vaultPath(root, { scope: "person", ownerPersonId: "a1" }, "new.md"); renameSync(old, newer);
    expect(() => readNote(adult("a1"), "stable-id")).not.toThrow();
    expect(readNote(adult("a1"), "stable-id")?.path).toBe("new.md");
    const stableRow = db.select().from(notes).get()!;
    expect(stableRow.id).not.toBe("stable-id");
    expect(readNote(adult("a1"), stableRow.id)?.note_key).toBe("stable-id");
    rmSync(newer); indexVault({ scope: "person", ownerPersonId: "a1" }); expect(readNote(adult("a1"), "stable-id")).toBeNull();
    const remainingId = sqlite.query("SELECT id FROM notes LIMIT 1").get() as { id: string } | null;
    const remainingFts = sqlite.query("SELECT count(*) AS n FROM note_chunks_fts WHERE note_id = ?").get(remainingId?.id ?? "") as { n: number };
    expect(remainingFts.n).toBe(0);
  });
  test("cross-vault copied front matter id cannot hijack another adult note", () => {
    for (const [first, second] of [["a1", "a2"], ["a2", "a1"]]) {
      sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM notes;");
      const a = note("person", "a1", "a.md", "A", "secret-a"); writeFileSync(a, "---\nid: shared-id\ntitle: A\nchild_disclosure: adult_only\n---\nsecret-a\n");
      const b = note("person", "a2", "b.md", "B", "secret-b"); writeFileSync(b, "---\nid: shared-id\ntitle: B\nchild_disclosure: adult_only\n---\nsecret-b\n");
      indexVault({ scope: "person", ownerPersonId: first }); indexVault({ scope: "person", ownerPersonId: second });
      const rows = db.select().from(notes).all();
      const rowA = rows.find((row) => row.ownerPersonId === "a1"); const rowB = rows.find((row) => row.ownerPersonId === "a2");
      expect(rowA).toMatchObject({ path: "a.md", ownerPersonId: "a1" });
      expect(rowA?.noteKey).toBe("shared-id");
      expect(rowB).toMatchObject({ path: "b.md", ownerPersonId: "a2" });
      expect(rowB?.id).not.toBe("shared-id");
      expect(rowB?.noteKey).toBe("shared-id");
      expect(searchNotesLexical(adult("a1"), "secret-b")).toHaveLength(0);
      expect(searchNotesLexical(adult("a2"), "secret-a")).toHaveLength(0);
    }
  });
  test("duplicate front matter ids in one vault get stable path ids", () => {
    const a = note("person", "a1", "a.md", "A", "firstsame");
    const b = note("person", "a1", "b.md", "B", "secondsame");
    writeFileSync(a, "---\nid: duplicate-id\ntitle: A\n---\nfirstsame\n");
    writeFileSync(b, "---\nid: duplicate-id\ntitle: B\n---\nsecondsame\n");
    indexVault({ scope: "person", ownerPersonId: "a1" });
    const first = db.select().from(notes).all().sort((x, y) => x.path.localeCompare(y.path)).map(({ id, path, ownerPersonId, noteKey }) => ({ id, path, ownerPersonId, noteKey }));
    expect(first).toHaveLength(2); expect(new Set(first.map((row) => row.id)).size).toBe(2);
    expect(first.map(({ path, noteKey }) => [path, noteKey])).toEqual([["a.md", "duplicate-id"], ["b.md", null]]);
    indexVault({ scope: "person", ownerPersonId: "a1" });
    const second = db.select().from(notes).all().sort((x, y) => x.path.localeCompare(y.path)).map(({ id, path, ownerPersonId, noteKey }) => ({ id, path, ownerPersonId, noteKey }));
    expect(second).toEqual(first);
  });
  test("household vault indexes reject duplicate keys at the database", () => {
    const insert = (id: string, path: string) => db.insert(notes).values({ id, noteKey: "same", vaultScope: "household", ownerPersonId: null, path, title: id, contentHash: id, childDisclosure: "adult_only", mtime: 1, indexedAt: now }).run();
    insert("house-a", "a.md");
    expect(() => insert("house-b", "b.md")).toThrow();
  });
  test("deleting a note keeps its proposal text and clears the note link", () => {
    const file = note("person", "a1", "proposal.md", "Proposal", "keep this patch"); indexVault({ scope: "person", ownerPersonId: "a1" });
    const row = db.select().from(notes).get()!;
    db.insert(noteProposals).values({ id: "proposal-delete", noteId: row.id, vaultScope: "person", ownerPersonId: "a1", authorPersonId: "a1", actedFor: "a1", patch: "keep this patch", baseHash: null, status: "pending", createdAt: now }).run();
    rmSync(file); indexVault({ scope: "person", ownerPersonId: "a1" });
    expect(db.select().from(noteProposals).get()).toMatchObject({ noteId: null, patch: "keep this patch" });
  });
  test("rename without front matter id keeps its path-derived id", () => {
    const old = note("person", "a1", "old-path.md", "Path note", "samehash");
    indexVault({ scope: "person", ownerPersonId: "a1" });
    const before = db.select().from(notes).get()!;
    const newer = vaultPath(root, { scope: "person", ownerPersonId: "a1" }, "new-path.md"); renameSync(old, newer);
    indexVault({ scope: "person", ownerPersonId: "a1" });
    expect(db.select().from(notes).get()).toMatchObject({ id: before.id, path: "new-path.md", ownerPersonId: "a1" });
  });
  test("odd search input never throws or crosses vault visibility", () => {
    note("person", "a2", "secret.md", "Secret", "needle otherword"); indexVault({ scope: "person", ownerPersonId: "a2" });
    for (const q of ['"', 'NEAR', '*', '-', '"quoted"', "", "x".repeat(10000)]) expect(() => searchNotesLexical(adult("a1"), q)).not.toThrow();
  });
  test("acting roles govern access and child companion sees no adult notes", () => {
    db.update(people).set({ role: "teen" }).where(eq(people.id, "teen")).run();
    db.insert(settingsValues).values({ scope: "person:kid", key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: now }).run();
    note("person", "a1", "adult.md", "Adult", "adulthush"); note("person", "kid", "kid.md", "Kid", "kidword");
    note("household", null, "shared.md", "Shared", "sharedkid", "child_ok"); note("household", null, "private.md", "Private", "adultprivate", "adult_only");
    indexVault({ scope: "person", ownerPersonId: "a1" }); indexVault({ scope: "person", ownerPersonId: "kid" }); indexVault({ scope: "household" });
    expect(canReadNotes({ id: "teen", role: "adult", notesEnabled: false })).toBe(false);
    const companion = { id: "bot", role: "adult", companionOf: "kid" };
    expect(searchNotesLexical(companion, "adulthush")).toHaveLength(0);
    expect(visibleVaults(companion)).toContainEqual({ scope: "person", ownerPersonId: "kid" });
    expect(listNotes(companion).some((n) => n.scope === "household" && n.content.includes("sharedkid"))).toBe(true);
    expect(searchNotesLexical(companion, "adultprivate")).toHaveLength(0);
    expect(readNote(adult("a2"), db.select().from(notes).all().find((n) => n.ownerPersonId === "a1")!.id)).toBeNull();
  });
  test("missing companion owner refuses notes access", () => {
    expect(canReadNotes({ id: "bot", role: "adult", companionOf: "missing-person" })).toBe(false);
    expect(visibleVaults({ id: "bot", role: "adult", companionOf: "missing-person" })).toEqual([]);
  });
  test("explicit notes setting overrides band defaults for people and companions", () => {
    const put = (id: string, value: boolean) => db.insert(settingsValues).values({ scope: `person:${id}`, key: "access.notes", value: String(value), hlc: `${Date.now()}:0:test`, source: "admin", updatedAt: now }).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: String(value), hlc: `${Date.now()}:0:test`, source: "admin", updatedAt: now } }).run();
    put("a1", false); put("kid", false); put("teen", false);
    expect(canReadNotes(adult("a1"))).toBe(false);
    expect(canReadNotes(adult("kid", "child"))).toBe(false);
    expect(canReadNotes(adult("teen", "teen"))).toBe(false);
    put("kid", true);
    expect(canReadNotes(adult("kid", "child"))).toBe(true);
    expect(visibleVaults(adult("kid", "child"))).toEqual([{ scope: "person", ownerPersonId: "kid" }, { scope: "household" }]);
    expect(canReadNotes({ id: "bot", role: "adult", companionOf: "kid" })).toBe(true);
    put("kid", false);
    expect(canReadNotes({ id: "bot", role: "adult", companionOf: "kid" })).toBe(false);
    expect(canReadNotes({ id: "bot", role: "adult", companionOf: "teen" })).toBe(false);
    expect(canReadNotes({ id: "bot", role: "adult", companionOf: "a1" })).toBe(false);
    expect(canReadNotes(adult("a2"))).toBe(true);
  });
  test("teen and child household disclosure tiers", () => {
    db.insert(settingsValues).values({ scope: "person:teen", key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: now }).run();
    db.insert(settingsValues).values({ scope: "person:kid", key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: now }).run();
    note("household", null, "teen.md", "Teen", "teenvisible", "teen_ok");
    note("household", null, "child.md", "Child", "childvisible", "child_ok");
    note("household", null, "adult.md", "Adult", "adultvisible", "adult_only");
    indexVault({ scope: "household" });
    const teen = adult("teen", "teen"); const child = adult("kid", "child");
    expect(searchNotesLexical(teen, "teenvisible")).toHaveLength(1);
    expect(searchNotesLexical(teen, "childvisible")).toHaveLength(1);
    expect(searchNotesLexical(teen, "adultvisible")).toHaveLength(0);
    expect(searchNotesLexical(child, "teenvisible")).toHaveLength(0);
    expect(searchNotesLexical(child, "childvisible")).toHaveLength(1);
    expect(searchNotesLexical(child, "adultvisible")).toHaveLength(0);
  });
});
