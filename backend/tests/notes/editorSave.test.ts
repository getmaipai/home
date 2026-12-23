import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { people, toolAudit, toolUndo } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { createApiKey } from "@/lib/apiKeys";
import { runUndo } from "@/lib/toolUndo";
import { writeNote } from "@/lib/notes/tools";
import { setNotesDataRootForTests, setVaultReadOnly, vaultPath } from "@/lib/notes/vault";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

let root = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "notes-editor-")); setNotesDataRootForTests(root); resetDb(); });
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });
const json = async (res: Response) => (await res.json()) as any;
function seed(scope: "person" | "household", owner: string | null, path: string, title: string, body: string) {
  const file = vaultPath(root, { scope, ownerPersonId: owner }, path); mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `---\nid: ${path}-id\ntitle: ${title}\nchild_disclosure: teen_ok\n---\n${body}\n`);
}
async function household() {
  const owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const ownerId = ((await setup.json()) as { person: { id: string } }).person.id;
  const adult = (await (await owner.post("/api/people", { displayName: "Pat", role: "adult", secret: "0000" })).json()) as { id: string };
  const adultClient = new TestClient(); await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" });
  return { owner, ownerId, adultClient, adultId: adult.id };
}
const idOf = async (c: TestClient, title: string) => (await json(await c.get("/api/notes"))).notes.find((n: any) => n.title === title).id as string;

describe("notes editor save routes", () => {
  test("read returns the body without front matter and writable true for an own note", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    const note = await json(await owner.get(`/api/notes/${await idOf(owner, "Tea")}`));
    expect(note.body).toBe("green tea"); expect(note.writable).toBe(true);
  });
  test("PUT saves title and text, keeps the front matter, answers a new hash, and leaves an undo receipt and an audit row", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    const id = await idOf(owner, "Tea"); const before = await json(await owner.get(`/api/notes/${id}`));
    const res = await owner.put(`/api/notes/${id}`, { title: "Tea notes", body: "black tea", expected_hash: before.hash });
    expect(res.status).toBe(200);
    const saved = await json(res); const after = await json(await owner.get(`/api/notes/${id}`));
    expect(after.title).toBe("Tea notes"); expect(after.body).toBe("black tea"); expect(after.hash).toBe(saved.hash);
    expect(readFileSync(vaultPath(root, { scope: "person", ownerPersonId: ownerId }, "tea.md"), "utf8")).toContain("child_disclosure: teen_ok");
    expect(db.select().from(toolUndo).all().length).toBe(1); expect(db.select().from(toolAudit).all().length).toBe(1);
  });
  test("a stale hash is a 409 and nothing is overwritten", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    const id = await idOf(owner, "Tea");
    const res = await owner.put(`/api/notes/${id}`, { title: "Tea", body: "mine", expected_hash: "0".repeat(64) });
    expect(res.status).toBe(409); expect((await json(res)).error).toContain("Reload");
    expect((await json(await owner.get(`/api/notes/${id}`))).body).toBe("green tea");
  });
  test("an empty title is a 400 that says what to do", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "x");
    const id = await idOf(owner, "Tea"); const { hash } = await json(await owner.get(`/api/notes/${id}`));
    const res = await owner.put(`/api/notes/${id}`, { title: "  ", body: "x", expected_hash: hash });
    expect(res.status).toBe(400); expect((await json(res)).error).toContain("Give the note a title");
  });
  test("a read-only source is not writable and refuses a save with 403", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "x");
    setVaultReadOnly(root, { scope: "person", ownerPersonId: ownerId }, true);
    const id = await idOf(owner, "Tea"); const note = await json(await owner.get(`/api/notes/${id}`));
    expect(note.writable).toBe(false);
    expect((await owner.put(`/api/notes/${id}`, { title: "Tea", body: "y", expected_hash: note.hash })).status).toBe(403);
  });
  test("an adult who is not an admin reads household notes but cannot save them", async () => {
    const { adultClient } = await household(); seed("household", null, "wifi.md", "Wifi", "the router is in the hall");
    const id = await idOf(adultClient, "Wifi"); const note = await json(await adultClient.get(`/api/notes/${id}`));
    expect(note.writable).toBe(false);
    const res = await adultClient.put(`/api/notes/${id}`, { title: "Wifi", body: "z", expected_hash: note.hash });
    expect(res.status).toBe(403); expect((await json(res)).error).toContain("admin");
    expect((await adultClient.post("/api/notes", { title: "House", body: "x", vault: "household" })).status).toBe(403);
  });
  test("POST creates a note in the person's vault, listed and readable, never over an existing name", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "ideas.md", "Ideas", "old");
    const res = await owner.post("/api/notes", { title: "Ideas", body: "new ideas", vault: "person" });
    expect(res.status).toBe(201);
    const titles = (await json(await owner.get("/api/notes"))).notes.map((n: any) => n.title);
    expect(titles.filter((t: string) => t === "Ideas").length).toBe(2);
    const created = await json(await owner.get(`/api/notes/${(await json(res)).id}`)); expect(created.body).toBe("new ideas");
  });
  test("the owner may create and save a household note", async () => {
    const { owner } = await household();
    const res = await owner.post("/api/notes", { title: "House rules", body: "shoes off", vault: "household" });
    expect(res.status).toBe(201);
    const { id, hash } = await json(res);
    expect((await owner.put(`/api/notes/${id}`, { title: "House rules", body: "shoes off, please", expected_hash: hash })).status).toBe(200);
  });
  test("a child is refused on save and create", async () => {
    const { owner } = await household();
    const kid = (await (await owner.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
    const kidClient = new TestClient(); await kidClient.post("/api/auth/select", { personId: kid.id });
    expect((await kidClient.post("/api/notes", { title: "x", body: "y" })).status).toBe(403);
    expect((await kidClient.put("/api/notes/anything", { title: "x", body: "y", expected_hash: "a" })).status).toBe(403);
  });

  test("another person's note id is a 404 on save and nothing of theirs is changed or created", async () => {
    const { owner, adultClient, adultId } = await household(); seed("person", adultId, "pat.md", "Pat private", "pat text");
    const patId = await idOf(adultClient, "Pat private");
    const res = await owner.put(`/api/notes/${patId}`, { title: "Taken", body: "mine now", expected_hash: "0".repeat(64) });
    expect(res.status).toBe(404);
    expect(readFileSync(vaultPath(root, { scope: "person", ownerPersonId: adultId }, "pat.md"), "utf8")).toContain("pat text");
    expect((await owner.post("/api/notes", { title: "Pat private", body: "x" })).status).toBe(201);
    expect((await json(await adultClient.get(`/api/notes/${patId}`))).body).toBe("pat text");
  });
  test("creating in a read-only vault is a 403 in plain words with no server path", async () => {
    const { owner, ownerId } = await household();
    setVaultReadOnly(root, { scope: "person", ownerPersonId: ownerId }, true);
    const res = await owner.post("/api/notes", { title: "New", body: "x" });
    expect(res.status).toBe(403);
    const error = (await json(res)).error as string;
    expect(error).toContain("read-only"); expect(error).not.toContain(root); expect(error).not.toContain("/");
  });
  test("a notes-scoped API key cannot save or create through the session routes", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "x");
    const id = await idOf(owner, "Tea");
    const key = createApiKey(db.select().from(people).where(eq(people.id, ownerId)).get()! as PersonRow, { name: "Agent", scopes: ["notes"], expires_in_days: 30 }).secret;
    const anon = new TestClient(); const headers = { Authorization: `Bearer ${key}` };
    expect([401, 403]).toContain((await anon.put(`/api/notes/${id}`, { title: "Tea", body: "y", expected_hash: "a" }, headers)).status);
    expect([401, 403]).toContain((await anon.post("/api/notes", { title: "Tea", body: "y" }, headers)).status);
    expect((await json(await owner.get(`/api/notes/${id}`))).body).toBe("x");
  });
  test("a title over 200 characters or a body over 256 KB is refused with 400 and writes nothing", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "x");
    const id = await idOf(owner, "Tea"); const { hash } = await json(await owner.get(`/api/notes/${id}`));
    expect((await owner.post("/api/notes", { title: "t".repeat(201), body: "x" })).status).toBe(400);
    expect((await owner.post("/api/notes", { title: "ok", body: "b".repeat(256 * 1024 + 1) })).status).toBe(400);
    expect((await owner.put(`/api/notes/${id}`, { title: "t".repeat(201), body: "x", expected_hash: hash })).status).toBe(400);
    expect((await owner.put(`/api/notes/${id}`, { title: "Tea", body: "b".repeat(256 * 1024 + 1), expected_hash: hash })).status).toBe(400);
    expect((await json(await owner.get("/api/notes"))).notes.length).toBe(1);
  });
  test("a 200 character title makes a file name of at most 120 letters", async () => {
    const { owner, ownerId } = await household();
    expect((await owner.post("/api/notes", { title: "word ".repeat(40).trim(), body: "x" })).status).toBe(201);
    const files = readdirSync(vaultPath(root, { scope: "person", ownerPersonId: ownerId }, "")).filter((f) => f.endsWith(".md"));
    expect(files.length).toBe(1); expect(files[0]!.length).toBeLessThanOrEqual(123);
  });
  test("a title with a newline, a --- line or a path never reaches the file name or the front matter", async () => {
    const { owner, ownerId } = await household();
    const res = await owner.post("/api/notes", { title: "Line one\n---\nid: forged\n../../x", body: "text" });
    expect(res.status).toBe(201);
    const { id } = await json(res); const note = await json(await owner.get(`/api/notes/${id}`));
    expect(note.title).toBe("Line one --- id: forged ../../x"); expect(note.body).toBe("text");
    const dir = vaultPath(root, { scope: "person", ownerPersonId: ownerId }, "");
    const files = readdirSync(dir).filter((f) => f.endsWith(".md")); expect(files).toEqual(["line-one-id-forged-x.md"]);
    expect(readFileSync(join(dir, files[0]!), "utf8").split("\n").filter((l) => l.startsWith("id:")).length).toBe(1);
  });
  test("a title with quotes or a colon round trips through save and re-index with the same title and file name", async () => {
    const { owner, ownerId } = await household();
    for (const title of ['"Hi"', "'Hi'", 'Say "hi" now', "Plan: next steps", '"Quoted": mixed"']) {
      const created = await json(await owner.post("/api/notes", { title, body: "one" }));
      const before = await json(await owner.get(`/api/notes/${created.id}`));
      expect(before.title).toBe(title);
      const saved = await owner.put(`/api/notes/${created.id}`, { title, body: "two", expected_hash: before.hash });
      expect(saved.status).toBe(200);
      const after = await json(await owner.get(`/api/notes/${created.id}`));
      expect(after.title).toBe(title); expect(after.path).toBe(before.path); expect(after.body).toBe("two");
      expect((await json(await owner.get("/api/notes"))).notes.filter((n: any) => n.title === title).length).toBe(1);
    }
    expect(readdirSync(vaultPath(root, { scope: "person", ownerPersonId: ownerId }, "")).filter((f) => f.endsWith(".md")).length).toBe(5);
  });
  test("an existing note whose title line is quoted the old way still reads the same", async () => {
    const { owner, ownerId } = await household();
    const file = vaultPath(root, { scope: "person", ownerPersonId: ownerId }, "old.md"); mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, '---\ntitle: "Old style"\n---\nbody\n');
    expect((await json(await owner.get("/api/notes"))).notes[0].title).toBe("Old style");
  });
  test("a note deleted on disk but still indexed is a plain 404, not a 500", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "x");
    const id = await idOf(owner, "Tea"); const { hash } = await json(await owner.get(`/api/notes/${id}`));
    unlinkSync(vaultPath(root, { scope: "person", ownerPersonId: ownerId }, "tea.md"));
    const res = await owner.put(`/api/notes/${id}`, { title: "Tea", body: "y", expected_hash: hash });
    expect([404]).toContain(res.status);
    const error = (await json(res)).error as string; expect(error).toContain("Reload"); expect(error).not.toContain(root);
  });
  test("the write itself refuses when the file changed after the caller's check, and when it is gone", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "x");
    const actor = db.select().from(people).where(eq(people.id, ownerId)).get()! as PersonRow;
    const vault = { scope: "person" as const, ownerPersonId: ownerId };
    expect(() => writeNote({ actor, vault, title: "Tea", body: "new", name: "tea", previous: "not what is on disk" })).toThrow();
    try { writeNote({ actor, vault, title: "Tea", body: "new", name: "tea", previous: "not what is on disk" }); } catch (e) { expect((e as { code: string }).code).toBe("NOTE_CHANGED"); }
    expect(readFileSync(vaultPath(root, vault, "tea.md"), "utf8")).toContain("x");
    try { writeNote({ actor, vault, title: "Gone", body: "new", name: "gone", previous: "was here" }); } catch (e) { expect((e as { code: string }).code).toBe("NOTE_GONE"); }
    expect(owner).toBeTruthy();
  });
  test("Undo of a saved edit puts the previous text back in the file", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "green tea");
    const file = vaultPath(root, { scope: "person", ownerPersonId: ownerId }, "tea.md"); const original = readFileSync(file, "utf8");
    const id = await idOf(owner, "Tea"); const { hash } = await json(await owner.get(`/api/notes/${id}`));
    expect((await owner.put(`/api/notes/${id}`, { title: "Tea", body: "black tea", expected_hash: hash })).status).toBe(200);
    expect(readFileSync(file, "utf8")).toContain("black tea");
    const receipt = db.select().from(toolUndo).all().at(-1)!;
    expect(runUndo(db.select().from(people).where(eq(people.id, ownerId)).get()! as PersonRow, receipt.id).ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(original);
  });
  test("a child with a real note id is refused on save and create, and the note is unchanged", async () => {
    const { owner, ownerId } = await household(); seed("person", ownerId, "tea.md", "Tea", "x");
    const id = await idOf(owner, "Tea"); const { hash } = await json(await owner.get(`/api/notes/${id}`));
    const kid = (await (await owner.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
    const kidClient = new TestClient(); await kidClient.post("/api/auth/select", { personId: kid.id });
    expect((await kidClient.put(`/api/notes/${id}`, { title: "Tea", body: "hacked", expected_hash: hash })).status).toBe(403);
    expect((await kidClient.post("/api/notes", { title: "Mine", body: "x" })).status).toBe(403);
    expect((await json(await owner.get(`/api/notes/${id}`))).body).toBe("x");
  });
});
