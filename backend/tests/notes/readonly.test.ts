import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "../reset-db";
import { ensureVault, isVaultReadOnly, setNotesDataRootForTests, setVaultReadOnly, vaultPath, type VaultRef } from "@/lib/notes/vault";
import { indexVault } from "@/lib/notes/index";
import { runUndo } from "@/lib/toolUndo";
import { toolUndo } from "@/db/schema";
import { runNotesTool } from "@/lib/notes/tools";

let root = "";
const now = new Date().toISOString();
const person = (id: string, role: string) => ({ id, displayName: id, nickname: null, bio: null, accent: null, birthdate: null, role, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:test", enabled: true, guestExpiresAt: null, controls: null, memorializedAt: null });
const own: VaultRef = { scope: "person", ownerPersonId: "adult" };
const household: VaultRef = { scope: "household" };
const call = (tool: string, args: Record<string, unknown>) => runNotesTool({ actor: person("adult", "admin") as never, tool, args, callId: "t", turnId: "turn", surface: "chat" });
const text = (r: Awaited<ReturnType<typeof call>>) => r.result?.reply?.text ?? "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notes-readonly-")); setNotesDataRootForTests(root); resetDb();
  sqlite.exec("DELETE FROM note_chunks_fts; DELETE FROM note_chunks; DELETE FROM note_links; DELETE FROM note_embeddings; DELETE FROM note_proposals; DELETE FROM notes;");
  db.insert(people).values(person("adult", "admin") as never).run();
});
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });

describe("read-only note sources", () => {
  test("the marker is per vault and can be cleared", () => {
    expect(isVaultReadOnly(root, own)).toBe(false);
    setVaultReadOnly(root, own, true);
    expect(isVaultReadOnly(root, own)).toBe(true);
    expect(isVaultReadOnly(root, household)).toBe(false);
    setVaultReadOnly(root, own, false);
    expect(isVaultReadOnly(root, own)).toBe(false);
  });
  test("create is refused with a plain message and writes nothing", async () => {
    ensureVault(root, own); setVaultReadOnly(root, own, true);
    const reply = text(await call("notes_create", { title: "Nope", body: "text", vault: "person" }));
    expect(reply).toContain("read-only");
    expect(reply).toMatch(/ask an admin|choose|instead/i);
    expect(existsSync(vaultPath(root, own, "nope.md"))).toBe(false);
  });
  test("append and capture are refused and the file is unchanged", async () => {
    ensureVault(root, own);
    const file = vaultPath(root, own, "src.md"); writeFileSync(file, "---\nid: 11111111-1111-1111-1111-111111111111\ntitle: Source\n---\noriginal\n"); indexVault(own);
    const read = text(await call("notes_read", { ref: "11111111-1111-1111-1111-111111111111" }));
    const hash = read.match(/hash: (\w+)/)![1]!;
    setVaultReadOnly(root, own, true);
    expect(text(await call("notes_append", { ref: "11111111-1111-1111-1111-111111111111", text: "more", expected_hash: hash }))).toContain("read-only");
    expect(text(await call("notes_capture", { items: ["milk"] }))).toContain("read-only");
    expect(text(await call("notes_capture", { text: "buy eggs" }))).toContain("read-only");
    expect(readFileSync(file, "utf8")).toContain("original");
    expect(readFileSync(file, "utf8")).not.toContain("more");
  });
  test("a read-only household vault refuses an admin and still reads and searches", async () => {
    mkdirSync(vaultPath(root, household), { recursive: true });
    writeFileSync(vaultPath(root, household, "manual.md"), "---\ntitle: Manual\nchild_disclosure: child_ok\n---\nfilter changes yearly\n"); indexVault(household);
    setVaultReadOnly(root, household, true);
    expect(text(await call("notes_create", { title: "Edit", body: "x", vault: "household" }))).toContain("read-only");
    expect(text(await call("notes_search", { query: "filter" }))).toContain("Manual");
    expect(text(await call("notes_list", {}))).toContain("Manual");
  });
  test("writes work again once the source is writable", async () => {
    ensureVault(root, own); setVaultReadOnly(root, own, true); setVaultReadOnly(root, own, false);
    expect(text(await call("notes_create", { title: "Fine", body: "text", vault: "person" }))).toContain("Saved Fine");
  });
  test("undo of a create and of an append is refused after the folder became read-only, and works after it is writable", async () => {
    const actor = person("adult", "admin") as never;
    const created = await call("notes_create", { title: "Undoable", body: "text", vault: "person" });
    const id = text(created).match(/\(([0-9a-f-]{36})\)/)![1]!;
    const file = vaultPath(root, own, "undoable.md");
    const hash = text(await call("notes_read", { ref: id })).match(/hash: (\w+)/)![1]!;
    await call("notes_append", { ref: id, text: "extra", expected_hash: hash });
    const rows = db.select().from(toolUndo).all();
    const appendRow = rows.find((r) => r.action === "append")!; const createRow = rows.find((r) => r.action === "create")!;
    setVaultReadOnly(root, own, true);
    const before = readFileSync(file, "utf8");
    const a = runUndo(actor, appendRow.id); const c = runUndo(actor, createRow.id);
    expect(a.ok).toBe(false); expect(c.ok).toBe(false);
    expect((a as { error: string }).error).toContain("read-only"); expect((c as { error: string }).error).toContain("read-only");
    expect(readFileSync(file, "utf8")).toBe(before);
    setVaultReadOnly(root, own, false);
    expect(runUndo(actor, appendRow.id).ok).toBe(true);
  });
  test("an admin household append is refused when the marker appears after the note was read", async () => {
    mkdirSync(vaultPath(root, household), { recursive: true });
    writeFileSync(vaultPath(root, household, "shared.md"), "---\nid: 22222222-2222-2222-2222-222222222222\ntitle: Shared\n---\nbody\n"); indexVault(household);
    const hash = text(await call("notes_read", { ref: "22222222-2222-2222-2222-222222222222" })).match(/hash: (\w+)/)![1]!;
    setVaultReadOnly(root, household, true);
    expect(text(await call("notes_append", { ref: "22222222-2222-2222-2222-222222222222", text: "late", expected_hash: hash }))).toContain("read-only");
    expect(readFileSync(vaultPath(root, household, "shared.md"), "utf8")).not.toContain("late");
  });
  test("a dangling symlink marker counts as read-only and is never written through", () => {
    ensureVault(root, own);
    symlinkSync(join(root, "nowhere"), join(vaultPath(root, own), ".maipai-readonly"));
    expect(isVaultReadOnly(root, own)).toBe(true);
    expect(() => setVaultReadOnly(root, own, true)).toThrow(/symbolic link/);
    expect(() => setVaultReadOnly(root, own, false)).toThrow(/symbolic link/);
    expect(existsSync(join(root, "nowhere"))).toBe(false);
  });
});
