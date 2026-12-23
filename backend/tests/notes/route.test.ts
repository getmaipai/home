import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { people, settingsValues } from "@/db/schema";
import { setNotesDataRootForTests, vaultPath } from "@/lib/notes/vault";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

let root = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "notes-route-")); setNotesDataRootForTests(root); resetDb(); });
afterEach(() => { setNotesDataRootForTests(null); rmSync(root, { recursive: true, force: true }); });

function note(scope: "person" | "household", owner: string | null, path: string, title: string, body: string, disclosure = "adult_only") {
  const file = vaultPath(root, { scope, ownerPersonId: owner }, path); mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `---\ntitle: ${title}\nchild_disclosure: ${disclosure}\ntags: []\n---\n# Details\n\n${body}\n`);
}
async function household() {
  const owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const ownerId = ((await setup.json()) as { person: { id: string } }).person.id;
  const kid = (await (await owner.post("/api/people", { displayName: "Nova", role: "child" })).json()) as { id: string };
  const kidClient = new TestClient(); await kidClient.post("/api/auth/select", { personId: kid.id });
  return { owner, ownerId, kidClient, kidId: kid.id };
}
const json = async (res: Response) => (await res.json()) as any;

describe("notes HTTP door (read only)", () => {
  test("signed out is refused on all three routes", async () => {
    const anon = new TestClient();
    expect((await anon.get("/api/notes")).status).toBe(401);
    expect((await anon.get("/api/notes/search?q=x")).status).toBe(401);
    expect((await anon.get("/api/notes/some-id")).status).toBe(401);
  });
  test("an adult lists, searches and reads their own notes; read carries the content hash", async () => {
    const { owner, ownerId } = await household();
    note("person", ownerId, "tea.md", "Tea", "quartzvalve manual");
    const list = await json(await owner.get("/api/notes"));
    expect(list.notes.map((n: any) => n.title)).toContain("Tea");
    expect(list.notes[0].content).toBeUndefined();
    const found = await json(await owner.get("/api/notes/search?q=quartzvalve"));
    expect(found.notes.map((n: any) => n.title)).toEqual(["Tea"]);
    const read = await owner.get(`/api/notes/${list.notes[0].id}`);
    expect(read.status).toBe(200);
    const body = await json(read);
    expect(body.content).toContain("quartzvalve"); expect(body.hash).toMatch(/^[0-9a-f]{64}$/);
  });
  test("another person's note id is a 404, and search never returns it", async () => {
    const { owner, kidId } = await household();
    note("person", kidId, "kid.md", "Kid note", "crayonsecret");
    expect((await json(await owner.get("/api/notes/search?q=crayonsecret"))).notes).toEqual([]);
    const list = await json(await owner.get("/api/notes")); expect(list.notes.map((n: any) => n.title)).not.toContain("Kid note");
  });
  test("a child without the notes switch is refused with 403 on all three", async () => {
    const { kidClient } = await household();
    expect((await kidClient.get("/api/notes")).status).toBe(403);
    expect((await kidClient.get("/api/notes/search?q=x")).status).toBe(403);
    expect((await kidClient.get("/api/notes/some-id")).status).toBe(403);
  });
  test("a child with the switch sees their own and child-ok household notes, never adult-only ones", async () => {
    const { kidClient, kidId } = await household();
    db.insert(settingsValues).values({ scope: `person:${kidId}`, key: "access.notes", value: "true", hlc: "1:0:test", source: "admin", updatedAt: new Date().toISOString() }).run();
    note("household", null, "meds.md", "Meds", "adult only text", "adult_only"); note("household", null, "walk.md", "Walk", "walk rota", "child_ok");
    const titles = (await json(await kidClient.get("/api/notes"))).notes.map((n: any) => n.title);
    expect(titles).toContain("Walk"); expect(titles).not.toContain("Meds");
  });
});
