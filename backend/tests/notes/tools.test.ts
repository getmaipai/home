import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { notes, people, settingsValues, toolAudit, toolUndo } from "@/db/schema";
import { resetDb } from "../reset-db";
import { setNotesDataRootForTests } from "@/lib/notes/vault";
import { vaultPath } from "@/lib/notes/vault";
import { indexVault } from "@/lib/notes/index";
import { notesToolsFor, runNotesTool } from "@/lib/notes/tools";
import { runUndo } from "@/lib/toolUndo";
import { embedPendingNoteChunks } from "@/lib/notes/search";

let root = "";
const now = new Date().toISOString();
const person = (id: string, role: string) => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-tools-")); setNotesDataRootForTests(root); resetDb();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  db.insert(people).values([person("adult", "adult"), person("other", "adult"), person("child", "child"), person("teen", "teen")] as never).run();
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });
const call = (actor: { id: string; role: string; companionOf?: string | null }, tool: string, args: Record<string, unknown>) => runNotesTool({ actor: actor as never, tool, args, callId: "test", turnId: "turn", surface: "chat" });
const git = (dir: string, ...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: dir }).stdout.toString().trim();

describe("in-process notes tools", () => {
  test("search finds body words without another person's note", async () => {
    await call(person("adult", "adult"), "notes_create", { title: "Mine", body: "quartzneedle", vault: "person" });
    await call(person("other", "adult"), "notes_create", { title: "Theirs", body: "otherneedle", vault: "person" });
    expect((await call(person("adult", "adult"), "notes_search", { query: "quartzneedle" })).result?.reply?.text).toContain("Mine");
    expect((await call(person("adult", "adult"), "notes_search", { query: "otherneedle" })).result?.reply?.text).not.toContain("Theirs");
  });
  test("child without switch has no notes tools; teen with switch sees own and disclosed household only", async () => {
    expect(notesToolsFor(person("child", "child") as never)).toEqual([]);
    db.insert(settingsValues).values({ scope: "person:teen", key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: now }).run();
    expect(notesToolsFor(person("teen", "teen") as never).map((spec) => spec.id)).toContain("notes_search");
    for (const [name, title, disclosure, text] of [["teen.md", "Kid safe", "teen_ok", "teen disclosure needle"], ["adult.md", "Adult only", "adult_only", "adult disclosure needle"]]) {
      const file = vaultPath(root, { scope: "household" }, name); mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, `---\ntitle: ${title}\nchild_disclosure: ${disclosure}\n---\n${text}\n`);
    }
    indexVault({ scope: "household" });
    await call(person("teen", "teen"), "notes_create", { title: "Teen own", body: "my note needle", vault: "person" });
    const text = (await call(person("teen", "teen"), "notes_search", { query: "needle" })).result?.reply?.text ?? "";
    expect(text).toContain("Kid safe"); expect(text).toContain("Teen own"); expect(text).not.toContain("Adult only");
  });
  test("create/read round trips and makes one commit", async () => {
    const actor = person("adult", "adult"); const created = await call(actor, "notes_create", { title: "Round trip", body: "full body", vault: "person" });
    expect(created.result?.reply?.text).toContain("Round trip");
    const row = db.select().from(notes).where(eq(notes.ownerPersonId, "adult")).get()!;
    expect((await call(actor, "notes_read", { ref: row.id })).result?.reply?.text).toContain("full body");
    const dir = join(root, "data", "notes", "people", "adult"); expect(git(dir, "rev-list", "--count", "HEAD")).toBe("1");
  });
  test("stale append conflicts without changing file", async () => {
    const actor = person("adult", "adult"); await call(actor, "notes_create", { title: "Stale", body: "original", vault: "person" });
    const row = db.select().from(notes).get()!; const path = join(root, "data", "notes", "people", "adult", row.path); const before = readFileSync(path, "utf8");
    expect((await call(actor, "notes_append", { ref: row.id, text: "new", expected_hash: "stale" })).result?.reply?.text?.toLowerCase()).toContain("conflict");
    expect(readFileSync(path, "utf8")).toBe(before);
  });
  test("undo create removes note and undo append restores previous content", async () => {
    const actor = person("adult", "adult"); await call(actor, "notes_create", { title: "Undo me", body: "first", vault: "person" });
    let receipt = db.select().from(toolUndo).all().at(-1)!; expect(runUndo(actor as never, receipt.id).ok).toBe(true); expect(db.select().from(notes).all()).toHaveLength(0);
    await call(actor, "notes_create", { title: "Append me", body: "before", vault: "person" }); let row = db.select().from(notes).get()!;
    const before = readFileSync(join(root, "data", "notes", "people", "adult", row.path), "utf8");
    await call(actor, "notes_append", { ref: row.id, text: "after", expected_hash: row.contentHash }); receipt = db.select().from(toolUndo).all().at(-1)!;
    expect(runUndo(actor as never, receipt.id).ok).toBe(true); expect(readFileSync(join(root, "data", "notes", "people", "adult", row.path), "utf8")).toBe(before); expect((await call(actor, "notes_read", { ref: row.id })).result?.reply?.text).toContain("before"); expect((await call(actor, "notes_read", { ref: row.id })).result?.reply?.text).not.toContain("after");
  });
  test("a child cannot create even a personal note without the notes switch", async () => {
    expect((await call(person("child", "child"), "notes_create", { title: "No", body: "x", vault: "person" })).result?.reply?.text).toContain("not available");
    expect(db.select().from(notes).all()).toHaveLength(0);
  });
  test("household note append follows the same admin only rule as create", async () => {
    db.update(people).set({ role: "admin" }).where(eq(people.id, "adult")).run();
    const admin = person("adult", "admin");
    await call(admin, "notes_create", { title: "House", body: "original", vault: "household", child_disclosure: "child_ok" });
    const row = db.select().from(notes).get()!;
    expect((await call(person("other", "adult"), "notes_append", { ref: row.id, text: "adult attempt", expected_hash: row.contentHash })).result?.reply?.text).toContain("only an admin");
    db.insert(settingsValues).values({ scope: "person:teen", key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: now }).run();
    expect((await call(person("teen", "teen"), "notes_append", { ref: row.id, text: "teen attempt", expected_hash: row.contentHash })).result?.reply?.text).toContain("only an admin");
    expect((await call(person("child", "child"), "notes_append", { ref: row.id, text: "child attempt", expected_hash: row.contentHash })).result?.reply?.text).toContain("not available");
    expect(readFileSync(join(root, "data", "notes", "household", row.path), "utf8")).not.toContain("attempt");
  });
  test("failed git commit restores note content and records no undo", async () => {
    const actor = person("adult", "adult");
    const dir = join(root, "data", "notes", "people", "adult"); mkdirSync(dir, { recursive: true });
    await Bun.write(join(dir, ".gitignore"), "") ;
    // Initialize the vault before locking the index, so the attempted write fails at git add.
    git(dir, "init", "-q");
    writeFileSync(join(dir, ".git", "config"), "[user]\\nname = test\\nemail = test@example.com\\n");
    writeFileSync(join(dir, ".git", "index.lock"), "locked");
    expect((await call(actor, "notes_create", { title: "Rollback", body: "x", vault: "person" })).result?.reply?.text).toContain("Could not save");
    expect(existsSync(join(dir, "rollback.md"))).toBe(false);
    expect(db.select().from(toolUndo).all()).toHaveLength(0);
  });
  test("append undo refuses to overwrite a later external edit", async () => {
    const actor = person("adult", "adult"); await call(actor, "notes_create", { title: "Careful", body: "base", vault: "person" });
    const row = db.select().from(notes).get()!; const path = join(root, "data", "notes", "people", "adult", row.path);
    await call(actor, "notes_append", { ref: row.id, text: "bot append", expected_hash: row.contentHash });
    writeFileSync(path, `${readFileSync(path, "utf8")}\\nexternal edit\\n`);
    const receipt = db.select().from(toolUndo).all().at(-1)!;
    expect(runUndo(actor as never, receipt.id).ok).toBe(false);
    expect(readFileSync(path, "utf8")).toContain("external edit");
  });
  test("every write is audited and household writes refuse minors", async () => {
    const child = person("child", "child"); const teen = person("teen", "teen");
    expect((await call(child, "notes_create", { title: "No", body: "x", vault: "household" })).result?.reply?.text?.toLowerCase()).toContain("refus");
    db.insert(settingsValues).values({ scope: "person:teen", key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: now }).run();
    expect((await call(teen, "notes_create", { title: "No", body: "x", vault: "household" })).result?.reply?.text?.toLowerCase()).toContain("refus");
    await call(person("adult", "adult"), "notes_create", { title: "Audited", body: "x", vault: "person" });
    expect(db.select().from(toolAudit).all().some((row) => row.tool === "notes" && row.decision === "do")).toBe(true);
  });
  test("capture creates a dated checklist", async () => {
    const result = await call(person("adult", "adult"), "notes_capture", { text: "buy tea, call the dentist" });
    expect(result.result?.reply?.text).toContain("Checklist"); expect(result.result?.reply?.text).toContain("- [ ] Buy tea"); expect(result.result?.reply?.text).toContain("- [ ] Call the dentist");
  });
  test("a model can append: the hash it needs is in what notes_read returns", async () => {
    const actor = person("adult", "adult"); await call(actor, "notes_create", { title: "Loop", body: "base", vault: "person" });
    const row = db.select().from(notes).get()!;
    const readText = (await call(actor, "notes_read", { ref: row.id })).result?.reply?.text ?? "";
    const hash = /([0-9a-f]{64})/.exec(readText)?.[1];
    expect(hash).toBeTruthy();
    expect((await call(actor, "notes_append", { ref: row.id, text: "more", expected_hash: hash })).result?.reply?.text).toContain("Appended");
  });
  test("undoing a create refuses when the file was edited and not yet re-indexed", async () => {
    const actor = person("adult", "adult"); await call(actor, "notes_create", { title: "Edited", body: "base", vault: "person" });
    const row = db.select().from(notes).get()!; const path = join(root, "data", "notes", "people", "adult", row.path);
    writeFileSync(path, `${readFileSync(path, "utf8")}\nmy own later words\n`);
    const receipt = db.select().from(toolUndo).all().at(-1)!;
    expect(runUndo(actor as never, receipt.id).ok).toBe(false);
    expect(readFileSync(path, "utf8")).toContain("my own later words");
  });
  test("a failed commit on append leaves the file as it was and nothing staged", async () => {
    const actor = person("adult", "adult"); await call(actor, "notes_create", { title: "Hooked", body: "base", vault: "person" });
    const row = db.select().from(notes).get()!; const dir = join(root, "data", "notes", "people", "adult"); const path = join(dir, row.path); const before = readFileSync(path, "utf8");
    const hook = join(dir, ".git", "hooks", "pre-commit"); mkdirSync(join(dir, ".git", "hooks"), { recursive: true }); writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const result = await call(actor, "notes_append", { ref: row.id, text: "doomed", expected_hash: row.contentHash });
    expect(result.result?.reply?.text).toContain("Could not save");
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(git(dir, "diff", "--cached", "--name-only")).toBe("");
    expect(db.select().from(toolUndo).all()).toHaveLength(1);
  });
  test("a title made only of punctuation still saves under a safe file name", async () => {
    const result = await call(person("adult", "adult"), "notes_create", { title: "!!!", body: "loud", vault: "person" });
    expect(result.result?.reply?.text).toContain("Saved");
    const row = db.select().from(notes).get()!; expect(row.path.startsWith(".")).toBe(false); expect(row.path.length).toBeGreaterThan(3);
  });
  test("another person's note id reads as not found, never its content", async () => {
    await call(person("other", "adult"), "notes_create", { title: "Theirs", body: "othersecret", vault: "person" });
    const row = db.select().from(notes).where(eq(notes.ownerPersonId, "other")).get()!;
    const text = (await call(person("adult", "adult"), "notes_read", { ref: row.id })).result?.reply?.text ?? "";
    expect(text).toContain("not found"); expect(text).not.toContain("othersecret");
  });
  test("child_disclosure outside the three allowed values cannot forge front matter", async () => {
    const actor = person("adult", "adult");
    await call(actor, "notes_create", { title: "Forge", body: "text", vault: "person", child_disclosure: "adult_only\nid: forged-id" });
    const row = db.select().from(notes).get(); expect(row).toBeTruthy();
    const raw = readFileSync(join(root, "data", "notes", "people", "adult", row!.path), "utf8");
    expect(raw.match(/^id:/gm)?.length).toBe(1); expect(raw).not.toContain("forged-id");
    expect(raw).toMatch(/child_disclosure: (adult_only|teen_ok|child_ok)\n/);
  });
  test("a failed commit while undoing a create leaves the note on disk, indexed and searchable", async () => {
    const actor = person("adult", "adult"); await call(actor, "notes_create", { title: "Stay", body: "stayneedle", vault: "person" });
    const row = db.select().from(notes).get()!; const dir = join(root, "data", "notes", "people", "adult"); const path = join(dir, row.path); const before = readFileSync(path, "utf8");
    const receipt = db.select().from(toolUndo).all().at(-1)!;
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true }); writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(runUndo(actor as never, receipt.id).ok).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(before);
    expect((await call(actor, "notes_search", { query: "stayneedle" })).result?.reply?.text).toContain("Stay");
    expect(git(dir, "diff", "--cached", "--name-only")).toBe("");
  });
  test("a failed commit while undoing an append leaves the appended text in place and nothing staged", async () => {
    const actor = person("adult", "adult"); await call(actor, "notes_create", { title: "Keep", body: "base", vault: "person" });
    const row = db.select().from(notes).get()!; const dir = join(root, "data", "notes", "people", "adult"); const path = join(dir, row.path);
    await call(actor, "notes_append", { ref: row.id, text: "appendedtext", expected_hash: row.contentHash });
    const after = readFileSync(path, "utf8"); const receipt = db.select().from(toolUndo).all().at(-1)!;
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true }); writeFileSync(join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(runUndo(actor as never, receipt.id).ok).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(after);
    expect(git(dir, "diff", "--cached", "--name-only")).toBe("");
  });
});

describe("notes_search hybrid (HOME-08)", () => {
  const AXES = ["puppy", "invoice"];
  const vec = (text: string) => AXES.map((w) => (text.toLowerCase().includes(w) ? 1 : 0));
  const embedder = async (texts: string[]) => ({ ok: true as const, model: "test-embed", vectors: texts.map(vec) });
  const searchWith = (actor: ReturnType<typeof person>, query: string, embedQuery: unknown) => runNotesTool({ actor: actor as never, tool: "notes_search", args: { query }, callId: "t", turnId: "turn", surface: "chat", embedQuery: embedQuery as never }).then((o) => o.result?.reply?.text ?? "");
  const seed = async () => {
    await call(person("adult", "adult"), "notes_create", { title: "Dog shots", body: "the puppy needs shots", vault: "person" });
    await call(person("other", "adult"), "notes_create", { title: "Their puppy", body: "the puppy is theirs", vault: "person" });
    await embedPendingNoteChunks(embedder);
  };
  const stubQuery = async () => ({ vector: new Float32Array([1, 0]), model: "test-embed" });
  test("a note sharing no word with the query is found through its vector", async () => {
    await seed();
    expect(await searchWith(person("adult", "adult"), "canine vaccination", stubQuery)).toContain("Dog shots");
    expect(await searchWith(person("adult", "adult"), "canine vaccination", async () => undefined)).toBe("No matching notes.");
  });
  test("a throwing or not ok embedder falls back to the lexical results", async () => {
    await seed();
    for (const bad of [async () => { throw new Error("engine down"); }, async () => undefined]) {
      expect(await searchWith(person("adult", "adult"), "shots", bad)).toContain("Dog shots");
    }
  });
  test("another person's closest note is never returned", async () => {
    await seed();
    const text = await searchWith(person("adult", "adult"), "canine vaccination", stubQuery);
    expect(text).not.toContain("Their puppy");
  });
});
